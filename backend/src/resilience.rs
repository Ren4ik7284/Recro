use std::collections::HashMap;
use std::hash::Hash;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::{watch, Mutex};

/// Lightweight in-memory TTL cache to shield upstream music APIs from duplicate requests.
#[derive(Clone)]
pub struct TtlCache<V> {
    inner: Arc<Mutex<HashMap<String, (V, Instant)>>>,
    max_entries: usize,
}

impl<V: Clone> TtlCache<V> {
    pub fn new(max_entries: usize) -> Self {
        Self {
            inner: Arc::new(Mutex::new(HashMap::new())),
            max_entries: max_entries.max(64),
        }
    }

    pub async fn get(&self, key: &str) -> Option<V> {
        let mut map = self.inner.lock().await;
        if let Some((val, exp)) = map.get(key) {
            if Instant::now() < *exp {
                return Some(val.clone());
            }
            map.remove(key);
        }
        None
    }

    pub async fn insert(&self, key: String, value: V, ttl: Duration) {
        let mut map = self.inner.lock().await;
        if map.len() >= self.max_entries {
            let now = Instant::now();
            map.retain(|_, (_, exp)| *exp > now);
            if map.len() >= self.max_entries {
                if let Some(first_key) = map.keys().next().cloned() {
                    map.remove(&first_key);
                }
            }
        }
        map.insert(key, (value, Instant::now() + ttl));
    }
}

/// Simple circuit breaker per upstream provider to back off on 429/403 rate limits.
#[derive(Clone)]
pub struct CircuitBreaker {
    inner: Arc<Mutex<HashMap<String, (u32, Option<Instant>)>>>,
    threshold: u32,
    cooldown: Duration,
}

impl CircuitBreaker {
    pub fn new(threshold: u32, cooldown: Duration) -> Self {
        Self {
            inner: Arc::new(Mutex::new(HashMap::new())),
            threshold: threshold.max(1),
            cooldown,
        }
    }

    pub async fn is_open(&self, provider: &str) -> bool {
        let mut map = self.inner.lock().await;
        if let Some((_, Some(until))) = map.get(provider) {
            if Instant::now() < *until {
                return true;
            }
            map.remove(provider);
        }
        false
    }

    pub async fn record_failure(&self, provider: &str) {
        let mut map = self.inner.lock().await;
        let entry = map.entry(provider.to_string()).or_insert((0, None));
        entry.0 += 1;
        if entry.0 >= self.threshold {
            entry.1 = Some(Instant::now() + self.cooldown);
        }
    }

    pub async fn record_success(&self, provider: &str) {
        let mut map = self.inner.lock().await;
        map.remove(provider);
    }
}

/// Race-free singleflight deduplicator using `tokio::sync::watch`.
/// Ensures only one upstream fetch runs per key concurrently; followers wait
/// without deadlocking even if the leader completes immediately.
#[derive(Clone, Default)]
pub struct Singleflight<K: Eq + Hash + Clone + Send + 'static> {
    inflight: Arc<Mutex<HashMap<K, watch::Receiver<bool>>>>,
}

impl<K: Eq + Hash + Clone + Send + 'static> Singleflight<K> {
    pub fn new() -> Self {
        Self {
            inflight: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    /// Returns `Some(guard)` for the leader that must execute the work,
    /// or `None` after waiting (up to `wait_timeout`) for the leader to finish.
    pub async fn acquire_or_wait_timeout(
        &self,
        key: K,
        wait_timeout: Duration,
    ) -> Option<SingleflightGuard<K>> {
        let maybe_rx = {
            let mut map = self.inflight.lock().await;
            if let Some(rx) = map.get(&key) {
                Some(rx.clone())
            } else {
                let (tx, rx) = watch::channel(false);
                map.insert(key.clone(), rx);
                return Some(SingleflightGuard {
                    key,
                    tx: Some(tx),
                    inflight: self.inflight.clone(),
                });
            }
        };

        if let Some(mut rx) = maybe_rx {
            let _ = tokio::time::timeout(wait_timeout, rx.wait_for(|done| *done)).await;
        }
        None
    }
}

pub struct SingleflightGuard<K: Eq + Hash + Clone + Send + 'static> {
    key: K,
    tx: Option<watch::Sender<bool>>,
    inflight: Arc<Mutex<HashMap<K, watch::Receiver<bool>>>>,
}

impl<K: Eq + Hash + Clone + Send + 'static> Drop for SingleflightGuard<K> {
    fn drop(&mut self) {
        if let Some(tx) = self.tx.take() {
            let _ = tx.send(true);
        }
        let key = self.key.clone();
        let removed = if let Ok(mut map) = self.inflight.try_lock() {
            map.remove(&key);
            true
        } else {
            false
        };
        if !removed {
            let inflight = self.inflight.clone();
            tokio::spawn(async move {
                inflight.lock().await.remove(&key);
            });
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::atomic::{AtomicUsize, Ordering};

    #[tokio::test]
    async fn test_ttl_cache_expiry_and_lookup() {
        let cache = TtlCache::new(64);
        cache.insert("k1".to_string(), 42u32, Duration::from_millis(80)).await;
        assert_eq!(cache.get("k1").await, Some(42));
        tokio::time::sleep(Duration::from_millis(100)).await;
        assert_eq!(cache.get("k1").await, None);
    }

    #[tokio::test]
    async fn test_circuit_breaker_opens_and_recovers() {
        let cb = CircuitBreaker::new(2, Duration::from_millis(80));
        assert!(!cb.is_open("deezer").await);
        cb.record_failure("deezer").await;
        assert!(!cb.is_open("deezer").await);
        cb.record_failure("deezer").await;
        assert!(cb.is_open("deezer").await);
        tokio::time::sleep(Duration::from_millis(100)).await;
        assert!(!cb.is_open("deezer").await);
        cb.record_failure("deezer").await;
        cb.record_success("deezer").await;
        assert!(!cb.is_open("deezer").await);
    }

    #[tokio::test]
    async fn test_singleflight_deduplicates_concurrent_callers() {
        let sf = Singleflight::<String>::new();
        let leader_runs = Arc::new(AtomicUsize::new(0));
        let mut handles = Vec::new();

        for _ in 0..10 {
            let sf_c = sf.clone();
            let runs_c = leader_runs.clone();
            handles.push(tokio::spawn(async move {
                if let Some(_guard) = sf_c
                    .acquire_or_wait_timeout("same-track".to_string(), Duration::from_secs(2))
                    .await
                {
                    runs_c.fetch_add(1, Ordering::SeqCst);
                    tokio::time::sleep(Duration::from_millis(60)).await;
                    true
                } else {
                    false
                }
            }));
        }

        let mut leaders = 0;
        for h in handles {
            if h.await.unwrap() {
                leaders += 1;
            }
        }
        assert_eq!(leaders, 1);
        assert_eq!(leader_runs.load(Ordering::SeqCst), 1);
    }
}
