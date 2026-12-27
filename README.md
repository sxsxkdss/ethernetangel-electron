# ethernetangel Desktop

Кроссплатформенный десктоп-клиент для [ethernetangel.com](https://ethernetangel.com) (Windows и Linux) в духе BetterSoundCloud: обёртка над веб-приложением с сохранением 100% функционала сайта и его строгого CSP.

## Возможности

- **Системный трей** — сворачивание в трей при закрытии, меню управления (Пуск/Пауза, След./Пред., Тексты, EQ, Настройки), автозапуск с ОС (Windows / Linux `.desktop`).
- **Discord Rich Presence (RPC)** — статус `Listening`, прогресс-бар времени (с учётом скорости `Slowed`/`Speed up`), обложка трека, бейдж источника `[LOC]` / `[SC]` / `[YT]`, кнопка `Listen on ethernetangel`, автопереподключение.
- **Синхронизированные тексты песен (LRCLIB)** — загрузка через main-процесс Electron (в обход CSP сайта), кликабельные LRC-строки с перемоткой, обычный текст при отсутствии синхронизации, ручной сдвиг тайминга (`±0.5s`).
- **10-полосный эквалайзер и визуализатор** — Web Audio API (`32 Hz – 16 kHz`, preamp, 8 пресетов) + монохромный визуализатор (`Bars`, `Wave`, `Mirror`) над доком плеера.
- **Last.fm скроблинг** — авторизация через браузер, `Now Playing` и автоматический `Scrobble` (50% трека или 4 минуты).
- **Кастомный монохромный titlebar** — в стиле `ethernetangel` с навигацией и быстрыми кнопками `[Текст]`, `[EQ]`, `[Визуал]`, `[Настройки]` (можно переключить обратно на системную рамку ОС).
- **Глобальные горячие клавиши** — настраиваемые комбинации (по умолчанию `Ctrl+Alt+Space`, `Ctrl+Alt+Right`, `Ctrl+Alt+Left`, `Ctrl+Alt+L`), не конфликтующие с аппаратными медиаклавишами ОС.
- **Переключение сервера** — по умолчанию `https://ethernetangel.com`, в настройках можно указать локальный `http://127.0.0.1:3000`.

## Запуск в режиме разработки

```bash
cd desktop
npm install
# В npm 11+, если postinstall Electron был пропущен:
node node_modules/electron/install.js
npm start
```

> В Windows PowerShell при запрете скриптов используйте `cmd /c "npm start"` или `npm.cmd start`.

## Настройка Discord RPC

1. Откройте [Discord Developer Portal](https://discord.com/developers/applications) и создайте новое приложение (например, `ethernetangel`).
2. Скопируйте **Application ID (Client ID)**.
3. Откройте `[Настройки]` в верхнем titlebar → раздел **Discord Rich Presence** → вставьте Client ID и нажмите `[Сохранить]`.

## Настройка Last.fm

1. Создайте API-приложение на [last.fm/api/account/create](https://www.last.fm/api/account/create).
2. Введите **API Key** и **API Secret** в `[Настройки]` → **Last.fm скроблинг**.
3. Нажмите `[Авторизовать Last.fm]`, подтвердите доступ в открывшемся браузере, затем нажмите `[Подтвердить вход]`.

## Сборка релизов

- **Windows** (NSIS-установщик + Portable `.exe`):
  ```bash
  npm run build:win
  ```
- **Windows без упаковщика** (быстрая проверка `dist/win-unpacked/ethernetangel.exe`):
  ```bash
  npm run build:win:dir
  ```
- **Linux** (`AppImage` + `.deb`):
  ```bash
  npm run build:linux
  ```
- **Проверка кода и юнит-тесты**:
  ```bash
  node scripts/verify.js
  ```

> **Примечание по сборке на Windows:** в [package.json](package.json) временно указан `"signAndEditExecutable": false`, чтобы `electron-builder` не падал на распаковке `winCodeSign` без прав на симлинки (нужен режим разработчика Windows или запуск от администратора). Если права есть или используется сертификат подписи, уберите это поле — тогда `electron-builder` вошьёт `assets/icon.ico` прямо в `.exe`.
