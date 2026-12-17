<div align="center">

# NYROSOFT STATUS

### Loyihalar · Servislar · Botlar · Workerlar · Rejali vazifalar

**Python monitor va oddiy HTML/CSS/JavaScript holat sahifasi**

![Python](https://img.shields.io/badge/Python-3-3776AB?logo=python&logoColor=white)
![SQLite](https://img.shields.io/badge/SQLite-history-003B57?logo=sqlite&logoColor=white)
![JavaScript](https://img.shields.io/badge/JavaScript-tests-F7DF1E?logo=javascript&logoColor=black)
![Frontend](https://img.shields.io/badge/Frontend-static-1EB53A)

[Status sahifasi](https://status.nyrosoft.uz) · [Dasturchi](https://t.me/ismoillooff)

</div>

---

## 📖 Loyiha haqida

NyroSoft Status bir serverdagi loyiha va infratuzilmaning kuzatilgan holatini jamlaydi. Monitor HTTP, systemd, timer, port, heartbeat, TLS, backup va disk tekshiruvlarini bajaradi. Public sahifa qayd etilgan natijalar, hodisalar va rejalashtirilgan texnik ishlarni ko‘rsatadi.

Monitor servislarni avtomatik tuzatadigan orchestrator emas. Natijani yig‘adi va holatni e’lon qiladi; servisni restart qilish yoki sozlamasini o‘zgartirish alohida operatsiyadir.

## 🧭 Mundarija

- [Imkoniyatlar](#-imkoniyatlar)
- [Arxitektura](#-arxitektura)
- [Tuzilma](#-tuzilma)
- [Boshlash](#-boshlash)
- [Registr va CLI](#-registr-va-cli)
- [Testlar](#-testlar)
- [Deploy](#-deploy)
- [Ma’lumotlar](#-malumotlar-va-chegaralar)
- [Aloqa](#-dasturchi)

## ✨ Imkoniyatlar

| Yo‘nalish | Tekshiruv |
|---|---|
| Veb | HTTP status va kerakli kontent, edge/origin holati |
| Jarayon | systemd service va timer |
| Tarmoq | TCP port va TLS muddati |
| Ishchi | Heartbeat va oxirgi ish vaqti |
| Saqlash | Disk va backup yangiligi |
| Public sahifa | Holat, uptime, hodisalar, maintenance, feed va badge |
| Registr | Validatsiya, loyiha manifesti va atomik yangilash |

## 🏗 Arxitektura

```text
projects.json ──> monitor/monitor.py run
                        ├─ probes.py     Tekshiruvlar
                        ├─ registry.py   Registr amallari
                        └─ statuspage.py Tarix va public eksport
                                 ├─ status.sqlite3
                                 └─ public/{status.json,feed.xml,badge.svg}
web/ ──> Nginx ──> Brauzer
```

## 📁 Tuzilma

```text
projects.example.json   Ochiq, namuna loyiha registri
projects.json           Shu namunaning ishga tushirish uchun nusxasi
monitor/                Python monitor, CLI va testlar
web/                    Statik sahifa, UI model va testlar
deploy/                 Deploy skripti, Nginx, CLI wrapper va systemd
```

Haqiqiy server registri va uning tarixi GitHub’ga yuklanmagan. Repo namuna `example.com` tekshiruvini beradi; uni o‘zingizning loyihalaringizga almashtiring.

## 🚀 Boshlash

Python 3, Node.js 22 (frontend model testlari uchun), Nginx va production’da systemd kerak. Monitorning asosiy qismi Python standart kutubxonasiga tayanadi; veb uchun npm build shart emas.

```bash
git clone https://github.com/ismoillooff/StatusNyroSoft.git
cd StatusNyroSoft
cp projects.example.json projects.json
python3 monitor/monitor.py registry validate
python3 monitor/monitor.py --help
```

`projects.json` ni lokal yoki server muhitiga moslab tahrirlang. CLI’ning ayrim buyruqlari server yo‘llari va huquqlariga tayanadi; systemd yoki lokal port tekshiruvi boshqa kompyuterda bir xil natija berishi kutilmaydi.

## 🗂 Registr va CLI

| Buyruq | Vazifa |
|---|---|
| `registry validate` | Registrning shakli va ichki bog‘lanishlari |
| `registry list` | Loyiha va komponentlar ro‘yxati |
| `run` | Davriy kuzatish va public eksport |
| `check` | Bir martalik tekshiruv |
| `show` | Joriy holat va ochiq hodisalar |
| `discover` | Registrga kirmagan host, port yoki unitlarni aniqlash |
| `deploy-check <project>` | Deploydan keyingi monitoring tekshiruvi |
| `incident` | Hodisani ochish va yangilash |
| `maintenance` | Rejalashtirilgan texnik ishlar |

```bash
python3 monitor/monitor.py registry list
python3 monitor/monitor.py incident --help
python3 monitor/monitor.py maintenance --help
```

Yangi loyiha manifestidagi komponent ID’lari takrorlanmasin. Endpoint, unit va backup yo‘llarini tekshiring; maxfiy tokenning o‘zini public registrga yozmang.

## 🧪 Testlar

```bash
python3 -m unittest discover -s monitor -p 'test_*.py'
node --test web/tests/model.test.js
python3 monitor/monitor.py registry validate
```

`monitor/selftest.py` serverga bog‘liq kengroq tekshiruvlarni o‘z ichiga oladi. Uni production’da ishlatishdan oldin nima yaratishi va tekshirishini o‘qing.

## 🌍 Deploy

`deploy/deploy.sh` frontend release’ini, CLI wrapper’ni, systemd unitni va Nginx sozlamasini o‘rnatadi. Uni bajarishdan oldin scriptdagi domen, kataloglar, TLS va registrni o‘zingizning muhitga moslang. Skript mavjud release va servislarni o‘zgartiradi.

Amaldagi xizmat `nyrosoft-status.service`; public fayllar `/var/lib/nyrosoft-status/status/public/`, sahifa release’lari `/var/www/nyrosoft/status/` ostida. Registr o‘zgarganda monitor uni keyingi davrda qayta o‘qiydi.

## 🔐 Ma’lumotlar va chegaralar

- SQLite tarix va operator qaydlarini saqlaydi; bu fayl repoga kiritilmaydi.
- Public JSON ichiga faqat ko‘rsatish uchun mo‘ljallangan maydonlarni chiqaring.
- Tekshiruv muvaffaqiyati butun biznes jarayoni muvaffaqiyatini kafolatlamaydi.
- Past huquq bilan ayrim systemd yoki filesystem tekshiruvlari ishlamasligi mumkin.
- Registr lock va tarix fayllari runtime material; kod manbasidan alohida saqlanadi.

## 🤝 Dasturchi

**Hayotbek Ismoilov — Ismoillooff** · [Telegram](https://t.me/ismoillooff) · [Portfolio](https://ismoillooff.uz/uz) · [GitHub](https://github.com/ismoillooff)

Koddan foydalanish va moslashtirish shartlarini muallif bilan kelishing. Bu repo real server credentiallari yoki private monitoring tarixini tarqatmaydi.
