<div align="center">

# 🎵 Recro

### Минималистичный веб-плеер, «Моя Волна», чарты и десктопный/TUI-клиенты

[![Live Demo](https://img.shields.io/badge/⚡_ОТКРЫТЬ_RECRO-recro--player.ru-007AFF?style=for-the-badge&logo=googlechrome&logoColor=white)](https://recro-player.ru)
[![Vercel Mirror](https://img.shields.io/badge/☁️_ЗЕРКАЛО-recro--player.vercel.app-000000?style=for-the-badge&logo=vercel&logoColor=white)](https://recro-player.vercel.app)
[![Download APK](https://img.shields.io/badge/📱_ANDROID_APK-Скачать-3DDC84?style=for-the-badge&logo=android&logoColor=white)](https://recro-player.vercel.app/recro.apk)
[![Download IPA](https://img.shields.io/badge/🍏_iOS_IPA-Sideload_/_PWA-white?style=for-the-badge&logo=apple&logoColor=black)](https://recro-player.vercel.app/recro.ipa)

[![Angular](https://img.shields.io/badge/Angular-21-dd0031.svg?style=flat-square&logo=angular&logoColor=white)](https://angular.dev)
[![Rust](https://img.shields.io/badge/Rust-Axum_0.8-dea584.svg?style=flat-square&logo=rust&logoColor=white)](https://www.rust-lang.org)
[![Turso](https://img.shields.io/badge/Turso-SQLite_Edge-00E699.svg?style=flat-square&logo=sqlite&logoColor=black)](https://turso.tech)
[![FFmpeg](https://img.shields.io/badge/FFmpeg-Audio_Engine-007808.svg?style=flat-square&logo=ffmpeg&logoColor=white)](https://ffmpeg.org)
[![PWA](https://img.shields.io/badge/PWA-v103_Ready-5A0FC8.svg?style=flat-square&logo=pwa&logoColor=white)](https://web.dev/progressive-web-apps/)
[![Argon2id](https://img.shields.io/badge/Auth-Argon2id_%2B_Resend-18181b.svg?style=flat-square)](https://cheatsheetseries.owasp.org/cheatsheets/Password_Storage_Cheat_Sheet.html)

**Recro** — быстрый музыкальный плеер без рекламы и подписок. Объединяет стриминг из глобальных каталогов и радиостанций, бесконечный поток **«Моя Волна»** с интерактивной 3D-сферой, подборки и чарты **Россия/СНГ + Мировой топ**, синхронизированные караоке-тексты, **анимированные фоны**, **умный таймер** и мгновенную облачную синхронизацию между устройствами.

</div>

---

> ### ⚡ **Онлайн-доступ и приложения**
>
> 🌐 **Основной сайт:** **[https://recro-player.ru](https://recro-player.ru)** *(зеркало: [recro-player.vercel.app](https://recro-player.vercel.app))*  
> 📱 **Android (APK):** **[https://recro-player.vercel.app/recro.apk](https://recro-player.vercel.app/recro.apk)**  
> *(Если открываете из Telegram/VK — нажмите `⋮` → «Открыть в браузере», чтобы встроенный браузер не блокировал загрузку)*  
> 🍏 **iPhone / iPad (PWA без сертификата):** откройте **[recro-player.ru](https://recro-player.ru)** в **Safari** → **«Поделиться»** → **«На экран "Домой"»**  
> 🍏 **iPhone / iPad (IPA для sideload):** **[https://recro-player.vercel.app/recro.ipa](https://recro-player.vercel.app/recro.ipa)** *(ESign, SideStore, AltStore, Scarlet, TrollStore)*  
> 🐧 **Linux (Desktop):** Electron-клиент (`AppImage` / `DEB`) с MPRIS D-Bus и треем — сборка через `scripts/build-linux.sh`  
> 💻 **Терминал (TUI):** лёгкий клиент на Rust (`recro-tui/` на базе `ratatui`)

---

## 📸 Скриншоты

### Главная и «Моя Волна» с 3D-сферой (Desktop & Mobile)
<p align="center">
  <img src="docs/screenshots/desktop_preview.png" alt="Recro Desktop — Моя Волна и 3D-сфера" width="74%" valign="top"/>
  <img src="docs/screenshots/mobile_preview.png" alt="Recro Mobile — Моя Волна" width="24%" valign="top"/>
</p>

### Чарты и тренды (Россия/СНГ и Мировой топ)
<p align="center">
  <img src="docs/screenshots/home_charts_desktop.png" alt="Recro — Чарты и тренды" width="100%"/>
</p>

### Фон и оформление & Музыкальный таймер *(Desktop)*
<p align="center">
  <img src="docs/screenshots/live_bg_settings.png" alt="Recro — Фон и оформление (живые обои и свой GIF/Видео)" width="49%"/>
  <img src="docs/screenshots/music_timer.png" alt="Recro — Музыкальный таймер" width="49%"/>
</p>

<details>
<summary><b>🎤 Посмотреть караоке-тексты и профиль с Топ-50 исполнителей</b></summary>
<br>

| Караоке / синхронизированные тексты | Профиль и ежедневный Топ исполнителей |
| :---: | :---: |
| <img src="docs/screenshots/lyrics_karaoke.png" alt="Синхронизированные тексты песен" width="480"/> | <img src="docs/screenshots/profile_top_artists.png" alt="Профиль и Топ-50 исполнителей" width="480"/> |

</details>

---

## ✨ Что умеет Recro

### 🌊 «Моя Волна» и 3D-сфера
- **Интерактивная 3D-сфера** (`app-wave-sphere`), реагирующая на воспроизведение и переключения треков.
- **Поиск фитов и похожих артистов:** распознаёт коллаборации (`feat`, `ft`, `фит`, `при уч.`, `x`, `&`) и расширяет поток близкими исполнителями.
- **Подбор по акустическому стилю**, а не только по жанровому ярлыку: режимы настроения, языковой фильтр (RU / зарубежное / любой), защита от спама одним артистом и повторов.
- **Мгновенный старт и предзагрузка:** предзагрузка следующих **2 треков** и zero-transcode AAC stream copy для быстрого переключения без лагов.

### 📊 Чарты, новинки и онлайн-радио
- Витрина **«Чарты и тренды»**: *Топ: Россия и СНГ*, *Мировой топ*, *Глобальный чарт*, *Выбор редакции*, *Вирусные хиты*, *Фонк и ремиксы*.
- **Ежедневный Топ-50 артистов Spotify** с числом слушателей, суточной динамикой и кэшированием на стороне Rust-бэкенда.
- Отдельная вкладка **Радио** с прямыми HTTPS-потоками и возможностью добавлять свои станции.

### 🎨 Фон и оформление *(Desktop)*
- Встроенные живые стили: **Обложка трека**, **Сетка**, **Волны**, **Дождь**.
- Загрузка **своего GIF или видео** в качестве фона (`/api/background/upload`).
- **Матовое стекло**, **адаптация акцентных цветов под фон/кадр**, настройка затемнения и размытия.

### ⏱️ Музыкальный таймер *(Desktop)*
- Длительность **15 / 25 / 30 / 45 / 60 / 90 мин** (слайдером до **120 мин**) с расчётом времени окончания.
- Режимы: **Фокус и учеба**, **Спорт и энергия**, **Сон и релакс**, **Только любимое**, **Вся моя музыка**.
- Автоподбор точного сета треков, кнопка перемешивания и плавное затухание (Fade-Out) в конце.

### 🎤 Караоке-тексты и звук
- **1:1 синхронизированные тексты** (LRCLIB, NetEase, Kugou с авто-фоллбэком).
- Калибровка сдвига (`-5s`, `-1s`, `-0.2s`, `В такт`, `+0.2s`, `+1s`, `+5s`) и отображение BPM.
- **Crossfade**, **нормализация громкости (EBU R128)**, спектральный визуализатор, Ambient Glow, поддержка локальных файлов (MP3, FLAC, WAV, M4A, OGG).

### 🔐 Аккаунт, облачная синхронизация и безопасность
- **Обязательное подтверждение email 6-значным кодом** при регистрации/входе (Resend).
- **Сброс пароля по 6-значному коду на почту:** кнопка «Забыли пароль?» → код из письма → ввод нового пароля **два раза** для подтверждения → одноразовое удаление кода и **сброс всех старых сессий** (TTL 10 мин, cooldown 60 с, до 5 попыток).
- **Вход и регистрация через Google OAuth 2.0** с разделением режимов.
- Пароли хранятся только в виде **Argon2id** (с автоматической миграцией старых bcrypt-хэшей).
- Сессионные cookie **`HttpOnly; Secure; SameSite=Lax`**, отзываемые серверные сессии, rate-limiting по IP и email, CSP/HSTS, корректный учёт реального IP за прокси (`TRUST_PROXY=true`) и структурированные логи `[SECURITY]` без секретов и кодов.
- **Мгновенная синхронизация медиатеки** через SSE (`/api/sync/events`), **история прослушиваний**, **Recro Wrapped** и **оффлайн-кэш в IndexedDB** (Service Worker `v103`).
- Мгновенное переключение языка **RU / EN**.

---

## 🏛️ Архитектура

```mermaid
flowchart TD
    subgraph Clients["Клиенты"]
        Web["Web / PWA v103 (Angular 21)"]
        Mobile["Android APK / iOS IPA"]
        Desktop["Linux Desktop (Electron 33 + MPRIS)"]
        TUI["recro-tui (Rust ratatui)"]
    end

    subgraph Edge["Edge / Proxy"]
        Vercel["Vercel Edge (recro-player.ru / .vercel.app)"]
        Caddy["Caddy 2 (TLS, Security Headers, Reverse Proxy)"]
    end

    subgraph Backend["Rust Axum 0.8 Backend"]
        API["REST API + SSE (/api/sync/events)"]
        Auth["Auth: Argon2id, Resend Codes, Google OAuth"]
        Stream["FFmpeg / zero-transcode AAC & Stream Cache"]
        Charts["Charts & Spotify Top-50 Worker"]
        SQLite[("SQLite (WAL)")]
    end

    subgraph External["Внешние сервисы"]
        Turso[("Turso Cloud Replication")]
        Resend["Resend Email API"]
        Sources["Deezer / SoundCloud / YouTube / LRCLIB / Kworb"]
    end

    Clients --> Vercel --> Caddy --> API
    API --> Auth --> Resend
    API --> Stream --> Sources
    API --> Charts --> Sources
    API --> SQLite --> Turso
```

---

## 💻 Технологический стек

| Часть | Стек |
| :--- | :--- |
| **Frontend** | Angular 21 (Signals, OnPush), TypeScript 5.9, SCSS, Vitest, PWA SW `v103` |
| **Backend** | Rust 2021, Axum 0.8, Tokio, SQLx, Reqwest (`rustls`), Argon2id, HMAC-SHA256, JWT |
| **База данных** | SQLite (WAL) + Turso Cloud (Edge-репликация) |
| **Медиа** | FFmpeg, yt-dlp, Web Audio API, Canvas 2D |
| **Desktop & TUI** | Electron 33 (`AppImage` / `DEB`, MPRIS D-Bus) · Rust `ratatui` + `crossterm` |
| **Инфраструктура** | Docker Compose, Caddy 2, Cloudflare Tunnel, Vercel Edge |

---

## 🚀 Быстрый запуск

### Требования
- **Docker** + **Docker Compose** *(для запуска контейнерами)*, либо для локальной разработки:
  - **Node.js** ≥ 20 и **npm**
  - **Rust** ≥ 1.80 и **Cargo**
  - **FFmpeg** и **yt-dlp** в `PATH`

### Вариант 1. Docker Compose
```bash
git clone https://github.com/Ren4ik7284/Recro.git
cd Recro

cp .env.example .env
# Укажите минимум JWT_SECRET (например: openssl rand -hex 32)

docker compose up --build -d
```
- Фронтенд: `http://127.0.0.1:4200`
- Бэкенд API: `http://127.0.0.1:8085`

### Вариант 2. Локальная разработка

**Бэкенд (Rust):**
```bash
cd backend
cp ../.env.example .env
cargo run
```
*API поднимется на `http://127.0.0.1:8085`.*

**Фронтенд (Angular):**
```bash
cd frontend
npm install
npm start
```
*Dev-сервер откроется на `http://localhost:4200`.*

**Linux Desktop (Electron):**
```bash
cd desktop
npm install
npm start        # запуск
npm run dist     # сборка AppImage и DEB
```

**Терминальный клиент (TUI):**
```bash
cd recro-tui
cargo run
```

---

## 🔧 Переменные окружения (`.env`)

Актуальный шаблон находится в [.env.example](.env.example):

| Переменная | Назначение | По умолчанию | Обязательно |
| :--- | :--- | :--- | :---: |
| `JWT_SECRET` | Секрет для подписи токенов и HMAC-хэшей кодов (≥ 32 байт) | — | **Да** |
| `DATABASE_URL` | Путь к SQLite-базе | `sqlite://signal.db?mode=rwc` | Нет |
| `HOST` | Адрес бинда бэкенда (`127.0.0.1` за прокси) | `127.0.0.1` | Нет |
| `PORT` | Порт бэкенда | `8085` | Нет |
| `TRUST_PROXY` | Доверять `X-Forwarded-For` / `CF-Connecting-IP` от прокси | `true` | Нет |
| `BASE_URL` | Публичный URL приложения | `https://recro-player.ru` | Нет |
| `ALLOWED_ORIGINS` | Разрешённые CORS origins через запятую (в проде только `https://`) | — | Рекомендуется |
| `RESEND_API_KEY` | API-ключ Resend для писем подтверждения и сброса пароля | — | Для email-кодов |
| `RESEND_FROM_EMAIL` | Адрес отправителя писем | `noreply@mail.recro-player.ru` | Нет |
| `EMAIL_SENDER_NAME` | Имя отправителя писем | `Recro` | Нет |
| `GOOGLE_CLIENT_ID` | Google OAuth 2.0 Client ID | — | Опционально |
| `TURSO_DATABASE_URL` | URL облачной БД Turso | — | Опционально |
| `TURSO_AUTH_TOKEN` | Токен записи/чтения Turso | — | Опционально |
| `CACHE_DIR` | Директория аудио- и медиа-кэша | `/var/www/recro/cache` | Нет |
| `YOUTUBE_PROXY` | Прокси для `yt-dlp` | — | Опционально |
| `YT_COOKIES_PATH` | Путь к cookies-файлу для `yt-dlp` | — | Опционально |

---

## 📡 Основные API эндпоинты

| Группа | Метод | Путь | Описание |
| :--- | :--- | :--- | :--- |
| **Система** | `GET` | `/api/health` | Проверка состояния бэкенда |
| **Авторизация** | `POST` | `/api/auth/register` · `/api/auth/login` · `/api/auth/logout` | Регистрация, вход, выход |
| | `GET` | `/api/auth/me` · `/api/auth/config` | Текущий профиль и конфиг Google OAuth |
| | `POST` | `/api/auth/profile` | Обновление профиля |
| | `POST` | `/api/auth/google` | Вход / регистрация через Google |
| | `POST` | `/api/auth/email/send-code` · `/api/auth/email/verify-code` | Отправка и проверка 6-значного кода email |
| | `POST` | `/api/auth/password/forgot` · `/api/auth/password/reset` | Сброс пароля по 6-значному коду |
| **Медиатека** | `GET/POST` | `/api/sync` | Загрузка и сохранение библиотеки |
| | `GET` | `/api/sync/events` | SSE-поток обновлений в реальном времени |
| | `GET/POST/DELETE` | `/api/history` | История прослушиваний |
| | `GET` | `/api/stats/wrapped` | Персональная статистика Wrapped |
| **Каталог** | `GET` | `/api/home` · `/api/charts` · `/api/charts/{id}` | Главная витрина и чарты |
| | `GET` | `/api/top-artists` · `/api/new-releases` | Топ-50 артистов Spotify и новинки |
| | `GET` | `/api/search` · `/api/recommendations` · `/api/similar-tracks` | Поиск и рекомендации |
| | `POST` | `/api/wave/discover` | Расширение потока «Моя Волна» |
| **Аудио и медиа** | `GET` | `/api/stream` · `/api/extract` · `/api/resolve-media` | Стриминг, извлечение и резолв медиа |
| | `GET` | `/api/lyrics` · `/api/cover` | Синхронизированные тексты и прокси обложек |
| | `GET/POST` | `/api/track/meta` | Метаданные трека |
| | `POST` | `/api/background/upload` | Загрузка пользовательского фона (GIF/видео) |

---

## 🧪 Тесты и сборка

```bash
# Бэкенд (Rust)
cd backend && cargo test

# Фронтенд (Angular + Vitest)
cd frontend && npm run build && npm test -- --watch=false

# Терминальный клиент
cd recro-tui && cargo check
```

## 🚀 Деплой

```bash
# Только фронтенд (VPS + Vercel)
bash scripts/deploy.sh frontend recro-fra
# или из frontend/: npm run deploy

# Полный деплой (фронтенд + release-сборка Rust-бэкенда в Docker + Vercel)
bash scripts/deploy.sh all recro-fra
# или из frontend/: npm run deploy:all
```

Сборка клиентских пакетов:
- Android APK: `scripts/build-apk.sh` *(переменные `RECRO_KEYSTORE_PASS` / `RECRO_KEY_PASS` задаются локально, keystore не хранится в git)*
- iOS IPA: `scripts/build-ipa.sh`
- Linux Desktop (`AppImage` / `DEB`): `scripts/build-linux.sh`

---

## 📁 Структура репозитория

```text
Recro/
├── backend/         # Rust Axum API, авторизация, чарты, стриминг и Turso-репликация
├── frontend/        # Angular 21 PWA (Service Worker v103, тесты Vitest)
├── desktop/         # Electron 33 клиент для Linux (MPRIS D-Bus, системный трей)
├── recro-tui/       # Терминальный клиент на Rust (ratatui)
├── docs/screenshots/# Скриншоты интерфейса для README
├── scripts/         # Деплой и сборка APK / IPA / Linux-пакетов
├── Caddyfile        # Конфиг reverse proxy и security-заголовков
└── docker-compose.yml
```

<div align="center">
  <b>Сделано для музыки без рекламы и лишнего шума 🎧</b>
</div>
