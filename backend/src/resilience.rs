use std::collections::HashMap;
use std::hash::Hash;
use std::sync::Arc;
use std::time::{Duration, Instant};
use tokio::sync::{Mutex, Notify};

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

/// Singleflight deduplicator: ensures only one upstream fetch runs per key concurrently.
#[derive(Clone, Default)]
pub struct Singleflight<K: Eq + Hash + Clone + Send + 'static> {
    inflight: Arc<Mutex<HashMap<K, Arc<Notify>>>>,
}

impl<K: Eq + Hash + Clone + Send + 'static> Singleflight<K> {
    pub fn new() -> Self {
        Self {
            inflight: Arc::new(Mutex::new(HashMap::new())),
        }
    }

    /// Returns `Some(guard)` for the leader that must execute the work,
    /// or `None` after waiting for the leader to finish.
    pub async fn acquire_or_wait(&self, key: K) -> Option<SingleflightGuard<K>> {
        let wait_notify = {
            let mut map = self.inflight.lock().await;
            if let Some(notify) = map.get(&key) {
                Some(notify.clone())
            } else {
                let notify = Arc::new(Notify::new());
                map.insert(key.clone(), notify.clone());
                None
            }
        };

        if let Some(notify) = wait_notify {
            notify.notified().await;
            None
        } else {
            Some(SingleflightGuard {
                key,
                inflight: self.inflight.clone(),
            })
        }
    }
}

pub struct SingleflightGuard<K: Eq + Hash + Clone + Send + 'static> {
    key: K,
    inflight: Arc<Mutex<HashMap<K, Arc<Notify>>>>,
}

impl<K: Eq + Hash + Clone + Send + 'static> Drop for SingleflightGuard<K> {
    fn drop(&mut self) {
        let key = self.key.clone();
        let inflight = self.inflight.clone();
        tokio::spawn(async move {
            if let Some(notify) = inflight.lock().await.remove(&key) {
                notify.notify_waiters();
            }
        });
    }
}
