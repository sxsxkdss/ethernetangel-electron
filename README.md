# ethernetangel Desktop

Десктопный клиент [ethernetangel.com](https://ethernetangel.com) для **Windows** и **Linux** с сохранением всего функционала сайта, системным треем, Discord Rich Presence, синхронизированными текстами песен, эквалайзером и скроблингом в Last.fm.

## Скачать

Актуальные сборки доступны в разделе [**Releases**](https://github.com/sxsxkdss/ethernetangel-electron/releases/latest):

| Платформа | Файл | Описание |
|---|---|---|
| **Windows** | `ethernetangel-Setup-*.exe` | Установщик (ярлыки на рабочем столе и в меню «Пуск») |
| **Windows** | `ethernetangel-Portable-*.exe` | Портативная версия без установки |
| **Linux** | `ethernetangel-*.AppImage` | Универсальный пакет для большинства дистрибутивов |
| **Linux** | `ethernetangel-*.deb` | Пакет для Debian / Ubuntu / Linux Mint |

## Возможности

- **Системный трей** — сворачивание в трей при закрытии окна, управление воспроизведением прямо из трея и автозапуск вместе с ОС.
- **Discord Rich Presence** — отображение текущего трека (`Listening`), обложки, прогресс-бара (с учётом `Slowed` / `Speed up`), бейджа источника `[LOC]` / `[SC]` / `[YT]` и кнопки перехода к треку.
- **Синхронизированные тексты песен (LRCLIB)** — выдвижная панель с кликабельными LRC-строками для перемотки и ручной подстройкой тайминга (`±0.5s`).
- **10-полосный эквалайзер и визуализатор** — `32 Hz – 16 kHz`, preamp, 8 пресетов и монохромный визуализатор (`Bars`, `Wave`, `Mirror`) над плеером.
- **Last.fm скроблинг** — `Now Playing` и автоматический скробл после 50% трека или 4 минут прослушивания.
- **Минималистичный titlebar** — монохромная верхняя панель в стиле `ethernetangel` с быстрым доступом к `[Текст]`, `[EQ]`, `[Визуал]` и `[Настройки]` (можно переключить на системную рамку ОС).
- **Глобальные горячие клавиши** — настраиваемые комбинации (по умолчанию `Ctrl+Alt+Space`, `Ctrl+Alt+Right`, `Ctrl+Alt+Left`, `Ctrl+Alt+L`) и поддержка аппаратных медиаклавиш клавиатуры.
- **Переключение сервера** — по умолчанию используется `https://ethernetangel.com`; в настройках можно указать собственный или локальный адрес.

## Установка

### Windows
- **Установщик:** запустите `ethernetangel-Setup-*.exe` и следуйте подсказкам.
- **Portable:** скачайте `ethernetangel-Portable-*.exe` и запускайте напрямую.

### Linux
- **AppImage:**
  ```bash
  chmod +x ethernetangel-*.AppImage
  ./ethernetangel-*.AppImage
  ```
- **Debian / Ubuntu (`.deb`):**
  ```bash
  sudo apt install ./ethernetangel-*.deb
  ```

## Настройка интеграций

Все параметры находятся в кнопке **`[Настройки]`** на верхней панели окна.

### Discord Rich Presence
1. Откройте [Discord Developer Portal](https://discord.com/developers/applications) и нажмите **New Application** (например, `ethernetangel`).
2. Скопируйте **Application ID**.
3. В приложении откройте `[Настройки]` → **Discord Rich Presence**, вставьте ID в поле **Discord Application Client ID** и нажмите `[Сохранить]`.

### Last.fm
1. Создайте API-приложение на [last.fm/api/account/create](https://www.last.fm/api/account/create).
2. Вставьте **API Key** и **API Secret** в `[Настройки]` → **Last.fm скроблинг**.
3. Нажмите `[Авторизовать Last.fm]`, подтвердите доступ в браузере и вернитесь в приложение — нажмите `[Подтвердить вход]`.
