/* status.nyrosoft.uz — the page. Data rules live in model.js (tested with `node --test`);
   this file only renders. No framework, no build step: the page must keep working when
   the rest of the platform does not. Text from status.json is only ever set with
   textContent, and styles only through CSSOM (the CSP has no 'unsafe-inline').
   What is shown comes from status.json, which the monitor builds from projects.json:
   one group per project, one row per component. Nothing here names a project. */
(() => {
  "use strict";

  const M = window.StatusModel;
  const STATUS_URL = "status.json";
  const FETCH_TIMEOUT_MS = 10_000;
  const TZ_MS = 5 * 3600_000; // Asia/Tashkent, no DST
  const TABS = ["holat", "tarix", "malumot"];
  const PERIODS = ["24h", "7d", "30d", "90d"];

  // ---------- texts ----------
  const I18N = {
    uz: {
      section: "Tizim holati", skip: "Asosiy qismga o'tish", theme: "Yorug' / qorong'i mavzu", title: "NyroSoft — tizim holati",
      tabsLabel: "Sahifa bo'limlari", tab: { holat: "Holat", tarix: "Tarix", malumot: "Ma'lumot" },
      loading: "Holat yuklanmoqda…",
      banner: {
        operational: "Barcha xizmatlar ishlamoqda",
        degraded: "Ayrim xizmatlar sekin ishlamoqda",
        partial_outage: "Ayrim xizmatlarda uzilish bor",
        major_outage: "Serverda katta uzilish",
        maintenance: "Texnik ishlar olib borilmoqda",
        partial_unknown: "Ayrim xizmatlar holati tasdiqlanmagan",
        no_data: "Hozircha yetarli ma'lumot yo'q",
        stale: "Monitoring ma'lumoti eskirgan",
        fetch_failed: "Holatni yangilab bo'lmadi",
        error: "Holat ma'lumotini yuklab bo'lmadi",
        loading: "Holat yuklanmoqda…",
      },
      detail: {
        operational: "Oxirgi tekshiruvda barcha xizmatlar javob berdi.",
        affected: "Ta'sir: {list}.",
        unknown: "Holati tasdiqlanmagan: {list}. Qolgan xizmatlarda muammo qayd etilmagan.",
        no_data: "Monitoring hali birorta tekshiruv natijasini yozmagan.",
        stale: "Oxirgi tekshiruv {d} oldin bo'lgan. Hozirgi holatni tasdiqlab bo'lmaydi; quyidagilar o'sha paytdagi holat.",
        fetch_failed: "Oxirgi so'rov muvaffaqiyatsiz bo'ldi. Quyida {t} dagi ma'lumot ko'rsatilgan; qayta urinib ko'ramiz.",
        error: "status.json yuklanmadi. Internet aloqasini tekshiring yoki birozdan keyin urinib ko'ring.",
      },
      lastCheck: "Oxirgi muvaffaqiyatli tekshiruv: {t} ({ago} oldin)", noCheck: "Hali tekshiruv bo'lmagan",
      pageUpdated: "Sahifa yangilandi: {t}", retry: "Qayta urinish",
      activeTitle: "Faol hodisalar va texnik ishlar", noActive: "Hozir faol hodisa yo'q.",
      incident: "Hodisa", maintenance: "Texnik ishlar", scheduledMaint: "Rejalashtirilgan texnik ishlar",
      impact: { major: "Xizmat ishlamasligi yoki uzilib qolishi mumkin.", minor: "Xizmat odatdagidan sekin ishlashi mumkin.", maintenance: "Ish vaqtida xizmat qisqa muddat ishlamasligi mumkin." },
      impactLabel: { major: "Jiddiy ta'sir", minor: "Kichik ta'sir", maintenance: "Texnik ishlar" },
      affects: "Ta'sir qilgan xizmatlar", started: "Boshlangan", lastUpdate: "Oxirgi yangilanish", stateLabel: "Holati",
      window: "Vaqti", startsIn: "{d} dan keyin", details: "Tafsilotlar", hide: "Yopish", ongoing: "davom etmoqda",
      noUpdates: "Hali yangilanish yozilmagan.",
      update: {
        investigating: "Tekshirilmoqda", identified: "Sabab aniqlandi", monitoring: "Tiklanish kuzatilmoqda", resolved: "Hal qilindi",
        scheduled: "Rejalashtirilgan", in_progress: "Davom etmoqda", completed: "Yakunlandi", cancelled: "Bekor qilindi", other: "Yangilanish",
      },
      heroTitle: "Barcha xizmatlar holati", heroLead: "Loyihalar, Telegram botlar va server xizmatlari bir joyda",
      live: { loading: "Ma'lumot yuklanmoqda…", error: "Ma'lumot yuklanmadi", live: "Monitoring faol · oxirgi tekshiruv {t} ({ago} oldin)",
        stale: "Ma'lumot eskirgan: oxirgi tekshiruv {ago} oldin bo'lgan", failed: "Yangilab bo'lmadi · {t} dagi ma'lumot ko'rsatilmoqda", none: "Hali tekshiruv bo'lmagan" },
      filtersLabel: "Xizmatlarni saralash",
      filter: { search: "Xizmat yoki loyiha nomi…", searchLabel: "Qidiruv", kind: "Turi", status: "Holati",
        none: "Tanlangan filtrga mos xizmat topilmadi.", result: "{n} ta xizmat ko'rsatilmoqda" },
      kindFilter: { all: "Barchasi", web: "Veb", api: "API", bot: "Telegram bot", agent: "Agent", worker: "Worker", jobs: "Vazifalar", infra: "Infratuzilma" },
      statusFilter: { all: "Barcha holatlar", problem: "Muammoli", operational: "Ishlamoqda", unknown: "Noma'lum", maintenance: "Texnik ishlar" },
      skind: { web: "Veb", api: "API", bot: "Telegram bot", agent: "Agent", worker: "Worker", scheduled: "Rejali vazifa", backup: "Zaxira", infra: "Infratuzilma" },
      col: { svc: "Xizmat", kind: "Turi", state: "Holat", uptime: "Mavjudlik", uptimeFor: "Mavjudlik · {p}", observed: "Kuzatuv", strip: "Oxirgi 24 soat" },
      count: "{n} ta xizmat", countFiltered: "{n} / {total} ta xizmat", projectStateLabel: "Loyiha holati",
      noUptimeYet: "Bu davrda hali kuzatuv yo'q — foiz yozilmaydi", ago: "{d} oldin",
      criticality: { critical: "Muhim", normal: "Oddiy", low: "Past" },
      checkState: { up: "o'tdi", degraded: "sekin", down: "o'tmadi", none: "natija yo'q" },
      limit: {
        origin_http: "Server ichidan, kutilgan javob kodi va sahifa belgisi bilan. Internet va Cloudflare yo'li kirmaydi.",
        edge_http: "Cloudflare javob berganini bildiradi; ilova ishlashini o'zi isbotlamaydi.",
        service_unit: "Faqat jarayon ishlayotganini tasdiqlaydi, uning vazifani bajarishini emas.",
        telegram_link: "Jarayonning Telegram serverlariga ochiq ulanishi bor. Xabarlarga to'g'ri javob berishini tasdiqlamaydi; ulanish 3 tekshiruv ketma-ket yo'q bo'lsa — uzilish.",
        heartbeat: "Xizmat o'z ish siklini belgilab boryapti; har bir vazifa natijasini tasdiqlamaydi.",
        scheduled_run: "Timer faol, oxirgi ishga tushish muvaffaqiyatli va o'z vaqtida. Navbatdagi ishni kutish — sog'lom holat.",
        tcp_port: "Ichki port ulanishni qabul qiladi; javob mazmuni tekshirilmaydi.",
        backup_age: "Nusxa olingani va yangiligi. Tiklash sinovi alohida va avtomatik tekshirilmaydi.",
        tls_expiry: "Sertifikat fayllarining muddati; 14 kundan kam qolsa — ogohlantirish.",
        disk_usage: "85% dan ko'p — ogohlantirish, 95% dan ko'p — uzilish.",
        unknown: "",
      },
      servicesTitle: "Loyihalar va xizmatlar", servicesAside: "Holat — oxirgi tekshiruv bo'yicha · chiziq — oxirgi 24 soat, 15 daqiqalik bo'laklar",
      status: { operational: "Ishlamoqda", degraded: "Sekin", outage: "Uzilish", maintenance: "Texnik ishlar", unknown: "Noma'lum" },
      observed: "Kuzatuv: {d}", observedNone: "Kuzatuv yo'q", uptimeShort: "{p}",
      svc: {
        period: "Kuzatuv davri", lastCheck: "Oxirgi tekshiruv", source: "O'lchov", since: "Joriy holat",
        sinceText: "{d} dan beri", day: "Oxirgi 24 soat", total: "Kuzatilgan butun davr",
        uptime: "Mavjudlik", down: "Uzilish", slow: "Sekinlashuv", maint: "Texnik ishlar", nodata: "Ma'lumotsiz",
        related: "Shu xizmatga oid hodisalar", noRelated: "Kuzatilgan davrda hodisa yo'q.", open: "Tafsilotni ochish", close: "Tafsilotni yopish",
        strip: "Oxirgi 24 soat, 15 daqiqalik bo'laklar",
        monitoredSince: "Kuzatuv boshlangan", coverage24: "Qamrov, 24 soat", latency: "Javob vaqti (bugun, o'rtacha)",
        noLatency: "Bu tekshiruv turida o'lchanmaydi", criticality: "Muhimligi", usedBy: "Foydalanadigan loyihalar", checks: "Tekshiruvlar",
      },
      probe: {
        origin_http: "Server ichidan HTTP tekshiruvi (shu serverdagi nginx orqali)",
        edge_http: "Shu serverdan public domen orqali Cloudflare'ga so'rov",
        service_unit: "Server ichida xizmat jarayoni ishlayotgani",
        tcp_port: "Server ichida xizmat ulanishni qabul qilayotgani",
        backup_age: "Oxirgi muvaffaqiyatli zaxira nusxaning yoshi",
        tls_expiry: "Serverdagi barcha SSL sertifikatlarning amal qilish muddati",
        disk_usage: "Server diskidagi bo'sh joy",
        telegram_link: "Telegram serverlari bilan aloqa",
        heartbeat: "Xizmatning ish sikli belgisi (heartbeat)",
        scheduled_run: "Rejali ishga tushish natijasi va muddati",
        unknown: "Noma'lum",
      },
      slot: { up: "Ishladi", degraded: "Sekin ishladi", down: "Uzilish bo'ldi", maint: "Texnik ishlar", nodata: "Ma'lumot yo'q", pre: "Monitoring hali boshlanmagan" },
      legend: { ok: "Ishladi", soft: "Qisqa muammo", warn: "Sekinlashuv / qisqa uzilish", bad: "Uzilish", maint: "Texnik ishlar", nodata: "Ma'lumot yo'q", pre: "Kuzatilmagan" },
      recentTitle: "Oxirgi 24 soatdagi hodisalar", noRecent: "Oxirgi 24 soatda hodisa bo'lmagan.",
      holatNote: "Batafsil tarix — «Tarix» bo'limida, monitoring qanday ishlashi — «Ma'lumot» bo'limida.",
      period: { "24h": "24 soat", "7d": "7 kun", "30d": "30 kun", "90d": "90 kun" }, periodLabel: "Davr",
      serviceLabel: "Xizmat", allServices: "Barcha xizmatlar", kindLabel: "Hodisa turi", projectLabel: "Loyiha", allProjects: "Barcha loyihalar",
      kind: { all: "Hammasi", major: "Uzilish", minor: "Sekinlashuv", maintenance: "Texnik ishlar" },
      coverage: "Tanlangan davr: {period}. Kuzatilgan: {observed} ({pct}).",
      coverageSince: " Monitoring {d} dan beri ishlaydi; undan oldingi vaqt uchun ma'lumot yo'q.",
      kpi: {
        uptime: "Mavjudlik", uptimeWorst: "Eng past mavjudlik", uptimeHint: "texnik ishlarsiz, kuzatilgan vaqt bo'yicha",
        down: "Uzilish davomiyligi", downWorst: "Eng uzoq uzilish", incidents: "Hodisalar", incidentsHint: "tanlangan filtr bo'yicha",
        coverage: "Monitoring qamrovi", coverageHint: "davrning qancha qismi kuzatilgan", none: "—", noData: "Yetarli ma'lumot yo'q",
      },
      table: { service: "Xizmat", uptime: "Mavjudlik", down: "Uzilish", slow: "Sekinlashuv", maint: "Texnik ishlar", nodata: "Ma'lumotsiz" },
      availabilityTitle: "Xizmatlar bo'yicha mavjudlik", timelineTitle: "Vaqt chizig'i",
      timelineAside: { "24h": "15 daqiqalik bo'laklar", day: "Kunlar, Toshkent vaqti" },
      latencyTitle: "Javob vaqti", latencyPick: "Xizmatni tanlang",
      latencySource: "Manba: server ichidan HTTP tekshiruvi (shu serverdagi nginx orqali). Bu foydalanuvchi brauzeridagi sahifa ochilish tezligi emas: internet va Cloudflare yo'li bunga kirmaydi.",
      latencyDaily: "Har kunning o'rtacha qiymati.", latency24: "Har 15 daqiqaning medianasi; p95 — oraliqda kamida {n} ta o'lchov bo'lsa.",
      stat: { n: "O'lchovlar", p50: "Mediana", p95: "p95", p99: "p99", min: "Eng tez", days: "Ma'lumotli kunlar", lo: "Eng past kunlik", hi: "Eng yuqori kunlik" },
      notEnough: "Foizlar uchun yetarli o'lchov yo'q: {n} ta, kamida {min} ta kerak.",
      latencyNone: "Bu davr uchun javob vaqti ma'lumoti yo'q.", latencyNoService: "Bu xizmat uchun javob vaqti o'lchanmaydi.",
      line: { median: "Mediana", p95: "p95", daily: "Kunlik o'rtacha" }, asTable: "Jadval ko'rinishida",
      colTime: "Vaqt", colValue: "Qiymat, ms",
      historyTitle: "Hodisalar tarixi", noHistory: "Tanlangan davr va filtr bo'yicha hodisa yo'q.",
      duration: "Davomiyligi: {d}",
      methodTitle: "Monitoring qanday ishlaydi",
      m: {
        what: "Nima tekshiriladi", where: "Qayerdan", how: "Qanday",
        interval: "Har bir xizmat har {n} soniyada tekshiriladi. Barcha tekshiruvlar loyihalar ishlayotgan serverning o'zida bajariladi. Serverga yangi loyiha joylashtirilganda u shu ro'yxatga qo'shiladi.",
        states: "Holatlar qanday belgilanadi",
        stateRules: [
          "Ishlamoqda — oxirgi tekshiruvda javob 2xx/3xx va {ms} ms dan tez.",
          "Sekin — javob bor, lekin {ms} ms dan sekin.",
          "Uzilish — javob yo'q yoki xato javob. Ketma-ket {down} ta muvaffaqiyatsiz tekshiruvdan keyin avtomatik hodisa ochiladi; {slow} daqiqa sekinlashuv — «kichik ta'sir» hodisasi.",
          "Hodisa ketma-ket {rec} ta muvaffaqiyatli tekshiruvdan keyin avtomatik yopiladi.",
          "Noma'lum — oxirgi {stale} soniyada tekshiruv natijasi yo'q yoki tekshiruvning o'zi natija bera olmadi. Natija yo'qligi hech qachon «ishlamoqda» deb hisoblanmaydi.",
          "Telegram bot, agent va workerlar porti bo'lmasa ham saytlar bilan teng kuzatiladi: jarayon holati va Telegram serverlariga ulanish alohida tekshiriladi.",
          "Rejali vazifalar (zaxira, to'lovlarni solishtirish va boshqalar): navbatdagi ishga tushishni kutish — sog'lom holat; oxirgi ishga tushish xato bilan tugasa yoki muddati o'tib ketsa — uzilish.",
          "Bir xizmatda bir nechta tekshiruv bo'lsa, eng yomon natija olinadi.",
        ],
        overall: "Umumiy holat qoidasi",
        overallRules: [
          "Tasdiqlangan uzilish yoki sekinlashuv har doim birinchi ko'rsatiladi.",
          "Asosiy xizmatlardan bittasining holati noma'lum bo'lsa, «Barcha xizmatlar ishlamoqda» deyilmaydi.",
          "Monitoring ma'lumoti eskirgan yoki sahifa yangilana olmagan bo'lsa, yangi tasdiq berilmaydi.",
          "Zaxira nusxalar, rejali vazifalar, SSL sertifikatlar va disk umumiy holatga ta'sir qilmaydi — ular foydalanuvchi ishlashiga bevosita bog'liq emas, lekin muammo bo'lsa o'z qatorida ko'rinadi.",
          "Har bir loyihaning holati uning xizmatlaridan eng yomonidir. Avtomatik hodisa har bir loyiha uchun alohida ochiladi.",
        ],
        uptime: "Mavjudlik qanday hisoblanadi",
        uptimeText: "Mavjudlik = (ishlagan + sekin ishlagan vaqt) ÷ (ishlagan + sekin + uzilish vaqti). Oldindan e'lon qilingan texnik ishlar vaqti hisobga kirmaydi va alohida ko'rsatiladi. Ma'lumot yo'q vaqt na «ishladi», na «uzilish» deb hisoblanadi — u «Ma'lumotsiz» sifatida alohida chiqadi. Barcha loyihalar uchun bitta o'rtacha foiz chiqarilmaydi: xizmatlar kesimida yoki eng past qiymat ko'rsatiladi.",
        nodata: "Ma'lumot yo'q oraliqlar",
        nodataText: "Monitoring boshlanishidan oldingi kunlar «Kuzatilmagan». Monitoring ishlay boshlagandan keyingi bo'sh oraliqlar «Ma'lumot yo'q» bo'lib qoladi. Monitoring 5 daqiqa va undan ko'p to'xtab qolsa, server qayta ishga tushganda bu vaqt uzilish sifatida yoziladi va hodisa ochiladi.",
        latency: "Javob vaqti manbalari",
        latencyKinds: [
          ["Server ichidan HTTP tekshiruvi", "bor — sahifadagi javob vaqti shu"],
          ["Shu serverdan public domen / Cloudflare orqali", "faqat «Tarmoq va himoya» qatorida: Cloudflare javob berganini bildiradi; 403 kabi javob ham tarmoq ishlayotganini ko'rsatadi, lekin ilova ishlayotganini isbotlamaydi"],
          ["Boshqa infratuzilmadan mustaqil tashqi tekshiruv", "hozircha yo'q"],
          ["Haqiqiy foydalanuvchilar brauzeridagi tezlik", "o'lchanmaydi"],
        ],
        limits: "Cheklovlar",
        limitsList: [
          "Monitoring loyihalar bilan bitta serverda ishlaydi. Server butunlay o'chsa, bu sahifa ham ochilmaydi va uzilish keyin, qayta ishga tushganda yoziladi.",
          "Mustaqil tashqi tekshiruv hali ulanmagan, shuning uchun internet provayderlari yoki Cloudflare yo'lidagi muammolar to'liq ko'rinmasligi mumkin.",
          "Har bir loyihaning asosiy manzillari tekshiriladi; ichki sahifalar va har bir foydalanuvchi amali alohida tekshirilmaydi.",
          "Botlar uchun Telegram ulanishi tekshiriladi, lekin bot xabarga to'g'ri javob berayotgani tekshirilmaydi: botlarning o'z heartbeat fayli hali yo'q.",
          "Zaxira nusxadan tiklash sinovi avtomatik bajarilmaydi; sahifa faqat nusxa olingani va yangiligini ko'rsatadi.",
        ],
        tz: "Barcha vaqtlar Toshkent vaqti (UTC+5) bo'yicha; kun 00:00 da boshlanadi.",
      },
      plannedTitle: "Hali yoqilmagan xizmatlar", plannedLead: "Registrda bor, lekin serverda hali ishga tushirilmagan. Ular kuzatilmaydi va umumiy holatga kirmaydi.",
      projectsTitle: "Kuzatilayotgan loyihalar", projectsAside: "{n} ta loyiha · {c} ta xizmat",
      projectsLead: "Serverda ishga tushirilgan har bir loyiha shu yerda. Holat — loyiha xizmatlarining oxirgi tekshiruvi bo'yicha.",
      projectCount: "{n} ta xizmat", projectOpen: "Saytni ochish",
      projectState: { ok: "Hammasi ishlamoqda", warn: "Sekinlashuv bor", bad: "Uzilish bor", unknown: "Tasdiqlanmagan" },
      factsTitle: "Umumiy ma'lumot",
      fact: { since: "Monitoring boshlangan", projects: "Loyihalar", components: "Kuzatilayotgan xizmatlar", tls: "Eng yaqin SSL muddati", interval: "Tekshiruv oralig'i", every: "har {n} soniya", restart: "Monitoring oxirgi qayta ishga tushgan", until: "{d} gacha ({n} kun)", unknown: "ma'lumot yo'q" },
      openTitle: "Ochiq ma'lumot",
      open: {
        json: "status.json — sahifadagi barcha ma'lumot, har daqiqada yangilanadi (CORS ochiq).",
        feed: "feed.xml — hodisalar va texnik ishlarning Atom lentasi (RSS o'quvchilar uchun).",
        badge: "badge.svg — umumiy holat nishoni, saytga rasm sifatida qo'yish mumkin.",
        copy: "Manzilni nusxalash",
      },
      copied: "Nusxalandi", copyFailed: "Nusxalab bo'lmadi",
      faqTitle: "Savol-javob",
      faqItems: [
        ["Sayt ochilmayapti, lekin bu yerda hammasi yashil. Nega?", "Monitoring server tomonidan tekshiradi. Muammo internet provayderi, Wi-Fi yoki brauzerda bo'lishi mumkin: boshqa tarmoq orqali urinib ko'ring."],
        ["Yangi loyiha qachon bu yerda paydo bo'ladi?", "Serverga joylashtirilgan kuni. Ro'yxatga qo'shilgan xizmat bir daqiqa ichida tekshirila boshlaydi; undan oldingi kunlar «Ma'lumot yo'q» bo'lib turadi."],
        ["Nega 90 kunlik foiz ko'rsatilmayapti?", "Monitoring yaqinda boshlangan. Sahifa faqat haqiqatan kuzatilgan vaqtni hisoblaydi va qamrovni ochiq yozadi."],
        ["Texnik ishlar oldindan e'lon qilinadimi?", "Ha. Rejalashtirilgan ishlar «Holat» bo'limining yuqorisida va Atom lentada boshlanishidan oldin chiqadi."],
      ],
      footNote: "Vaqtlar Toshkent vaqti (UTC+5) bo'yicha.",
      announce: "Tizim holati o'zgardi: {s}",
      months: ["yanvar", "fevral", "mart", "aprel", "may", "iyun", "iyul", "avgust", "sentyabr", "oktyabr", "noyabr", "dekabr"],
      dur: { sec: "{n} soniya", lessMin: "1 daqiqadan kam", min: "{n} daq.", hour: "{n} soat", day: "{n} kun" },
    },
    ru: {
      section: "Статус систем", skip: "Перейти к содержимому", theme: "Светлая / тёмная тема", title: "NyroSoft — статус систем",
      tabsLabel: "Разделы страницы", tab: { holat: "Статус", tarix: "История", malumot: "О странице" },
      loading: "Загружаем статус…",
      banner: {
        operational: "Все сервисы работают",
        degraded: "Некоторые сервисы работают медленно",
        partial_outage: "Сбой в работе некоторых сервисов",
        major_outage: "Крупный сбой сервера",
        maintenance: "Проводятся технические работы",
        partial_unknown: "Состояние некоторых сервисов не подтверждено",
        no_data: "Пока недостаточно данных",
        stale: "Данные мониторинга устарели",
        fetch_failed: "Не удалось обновить статус",
        error: "Не удалось загрузить данные о статусе",
        loading: "Загружаем статус…",
      },
      detail: {
        operational: "При последней проверке ответили все сервисы.",
        affected: "Затронуто: {list}.",
        unknown: "Не подтверждено: {list}. В остальных сервисах проблем не зафиксировано.",
        no_data: "Мониторинг ещё не записал ни одной проверки.",
        stale: "Последняя проверка была {d} назад. Текущее состояние подтвердить нельзя; ниже — состояние на тот момент.",
        fetch_failed: "Последний запрос не удался. Ниже — данные на {t}; попробуем ещё раз.",
        error: "Не удалось загрузить status.json. Проверьте подключение или попробуйте позже.",
      },
      lastCheck: "Последняя успешная проверка: {t} ({ago} назад)", noCheck: "Проверок ещё не было",
      pageUpdated: "Страница обновлена: {t}", retry: "Повторить",
      activeTitle: "Активные инциденты и технические работы", noActive: "Сейчас активных инцидентов нет.",
      incident: "Инцидент", maintenance: "Технические работы", scheduledMaint: "Плановые технические работы",
      impact: { major: "Сервис может не работать или прерываться.", minor: "Сервис может работать медленнее обычного.", maintenance: "Во время работ сервис может ненадолго быть недоступен." },
      impactLabel: { major: "Серьёзное влияние", minor: "Незначительное влияние", maintenance: "Тех. работы" },
      affects: "Затронутые сервисы", started: "Начало", lastUpdate: "Последнее обновление", stateLabel: "Статус",
      window: "Время", startsIn: "через {d}", details: "Подробнее", hide: "Скрыть", ongoing: "продолжается",
      noUpdates: "Обновлений пока нет.",
      update: {
        investigating: "Расследуем", identified: "Причина найдена", monitoring: "Наблюдаем за восстановлением", resolved: "Решено",
        scheduled: "Запланировано", in_progress: "Идут работы", completed: "Завершено", cancelled: "Отменено", other: "Обновление",
      },
      heroTitle: "Статус всех сервисов", heroLead: "Проекты, Telegram-боты и серверные сервисы в одном месте",
      live: { loading: "Загружаем данные…", error: "Данные не загрузились", live: "Мониторинг активен · последняя проверка {t} ({ago} назад)",
        stale: "Данные устарели: последняя проверка была {ago} назад", failed: "Не удалось обновить · показаны данные на {t}", none: "Проверок ещё не было" },
      filtersLabel: "Фильтр сервисов",
      filter: { search: "Название сервиса или проекта…", searchLabel: "Поиск", kind: "Тип", status: "Статус",
        none: "Нет сервисов под выбранный фильтр.", result: "Показано сервисов: {n}" },
      kindFilter: { all: "Все", web: "Веб", api: "API", bot: "Telegram-бот", agent: "Агент", worker: "Worker", jobs: "Задачи", infra: "Инфраструктура" },
      statusFilter: { all: "Все статусы", problem: "С проблемами", operational: "Работает", unknown: "Неизвестно", maintenance: "Тех. работы" },
      skind: { web: "Веб", api: "API", bot: "Telegram-бот", agent: "Агент", worker: "Worker", scheduled: "Задача по расписанию", backup: "Резервная копия", infra: "Инфраструктура" },
      col: { svc: "Сервис", kind: "Тип", state: "Статус", uptime: "Доступность", uptimeFor: "Доступн. · {p}", observed: "Наблюдение", strip: "Последние 24 часа" },
      count: "Сервисов: {n}", countFiltered: "Сервисов: {n} из {total}", projectStateLabel: "Статус проекта",
      noUptimeYet: "За этот период наблюдений ещё нет — процент не пишется", ago: "{d} назад",
      criticality: { critical: "Важный", normal: "Обычный", low: "Низкая" },
      checkState: { up: "пройдена", degraded: "медленно", down: "не пройдена", none: "нет результата" },
      limit: {
        origin_http: "Изнутри сервера, с ожидаемым кодом ответа и признаком страницы. Путь через интернет и Cloudflare не входит.",
        edge_http: "Показывает, что ответил Cloudflare; сам по себе не доказывает работу приложения.",
        service_unit: "Подтверждает только то, что процесс запущен, а не что он выполняет работу.",
        telegram_link: "У процесса есть открытое соединение с серверами Telegram. Не подтверждает правильные ответы; нет соединения 3 проверки подряд — сбой.",
        heartbeat: "Сервис отмечает свой рабочий цикл; не подтверждает результат каждой задачи.",
        scheduled_run: "Таймер активен, последний запуск успешен и вовремя. Ожидание следующего запуска — нормальное состояние.",
        tcp_port: "Внутренний порт принимает подключения; содержимое ответа не проверяется.",
        backup_age: "Копия сделана и свежая. Проверка восстановления — отдельная и автоматически не выполняется.",
        tls_expiry: "Срок файлов сертификатов; меньше 14 дней — предупреждение.",
        disk_usage: "Больше 85% — предупреждение, больше 95% — сбой.",
        unknown: "",
      },
      servicesTitle: "Проекты и сервисы", servicesAside: "Статус — по последней проверке · полоса — последние 24 часа, по 15 минут",
      status: { operational: "Работает", degraded: "Медленно", outage: "Сбой", maintenance: "Тех. работы", unknown: "Неизвестно" },
      observed: "Наблюдение: {d}", observedNone: "Нет наблюдений", uptimeShort: "{p}",
      svc: {
        period: "Период наблюдения", lastCheck: "Последняя проверка", source: "Измерение", since: "Текущее состояние",
        sinceText: "с {d}", day: "Последние 24 часа", total: "Весь период наблюдения",
        uptime: "Доступность", down: "Сбой", slow: "Замедление", maint: "Тех. работы", nodata: "Нет данных",
        related: "Инциденты этого сервиса", noRelated: "За период наблюдения инцидентов нет.", open: "Открыть подробности", close: "Скрыть подробности",
        strip: "Последние 24 часа, интервалы по 15 минут",
        monitoredSince: "Наблюдение с", coverage24: "Покрытие, 24 часа", latency: "Время ответа (сегодня, среднее)",
        noLatency: "Для этого типа проверки не измеряется", criticality: "Важность", usedBy: "Используют проекты", checks: "Проверки",
      },
      probe: {
        origin_http: "HTTP-проверка изнутри сервера (через nginx на этом сервере)",
        edge_http: "Запрос с этого сервера к Cloudflare через публичный домен",
        service_unit: "Процесс сервиса работает на сервере",
        tcp_port: "Сервис принимает подключения на сервере",
        backup_age: "Возраст последней успешной резервной копии",
        tls_expiry: "Срок действия всех SSL-сертификатов на сервере",
        disk_usage: "Свободное место на диске сервера",
        telegram_link: "Связь с серверами Telegram",
        heartbeat: "Отметка рабочего цикла сервиса (heartbeat)",
        scheduled_run: "Результат и срок запуска по расписанию",
        unknown: "Неизвестно",
      },
      slot: { up: "Работал", degraded: "Работал медленно", down: "Был сбой", maint: "Тех. работы", nodata: "Нет данных", pre: "Мониторинг ещё не работал" },
      legend: { ok: "Работал", soft: "Короткая проблема", warn: "Замедление / короткий сбой", bad: "Сбой", maint: "Тех. работы", nodata: "Нет данных", pre: "Не наблюдалось" },
      recentTitle: "Инциденты за последние 24 часа", noRecent: "За последние 24 часа инцидентов не было.",
      holatNote: "Подробная история — в разделе «История», как работает мониторинг — в разделе «О странице».",
      period: { "24h": "24 часа", "7d": "7 дней", "30d": "30 дней", "90d": "90 дней" }, periodLabel: "Период",
      serviceLabel: "Сервис", allServices: "Все сервисы", kindLabel: "Тип инцидента", projectLabel: "Проект", allProjects: "Все проекты",
      kind: { all: "Все", major: "Сбои", minor: "Замедления", maintenance: "Тех. работы" },
      coverage: "Выбранный период: {period}. Наблюдалось: {observed} ({pct}).",
      coverageSince: " Мониторинг работает с {d}; за более раннее время данных нет.",
      kpi: {
        uptime: "Доступность", uptimeWorst: "Самая низкая доступность", uptimeHint: "без тех. работ, по наблюдаемому времени",
        down: "Длительность сбоев", downWorst: "Самый долгий сбой", incidents: "Инциденты", incidentsHint: "по выбранному фильтру",
        coverage: "Покрытие мониторингом", coverageHint: "какая часть периода наблюдалась", none: "—", noData: "Недостаточно данных",
      },
      table: { service: "Сервис", uptime: "Доступность", down: "Сбой", slow: "Замедление", maint: "Тех. работы", nodata: "Нет данных" },
      availabilityTitle: "Доступность по сервисам", timelineTitle: "Шкала времени",
      timelineAside: { "24h": "Интервалы по 15 минут", day: "Дни, время Ташкента" },
      latencyTitle: "Время ответа", latencyPick: "Выберите сервис",
      latencySource: "Источник: HTTP-проверка изнутри сервера (через nginx на этом сервере). Это не скорость открытия страницы в браузере пользователя: путь через интернет и Cloudflare сюда не входит.",
      latencyDaily: "Среднее значение за каждый день.", latency24: "Медиана каждых 15 минут; p95 — если в интервале не меньше {n} измерений.",
      stat: { n: "Измерений", p50: "Медиана", p95: "p95", p99: "p99", min: "Быстрее всего", days: "Дней с данными", lo: "Минимум за день", hi: "Максимум за день" },
      notEnough: "Для процентилей мало измерений: {n}, нужно не меньше {min}.",
      latencyNone: "За этот период данных о времени ответа нет.", latencyNoService: "Для этого сервиса время ответа не измеряется.",
      line: { median: "Медиана", p95: "p95", daily: "Среднее за день" }, asTable: "В виде таблицы",
      colTime: "Время", colValue: "Значение, мс",
      historyTitle: "История инцидентов", noHistory: "За выбранный период и фильтр инцидентов нет.",
      duration: "Длительность: {d}",
      methodTitle: "Как работает мониторинг",
      m: {
        what: "Что проверяется", where: "Откуда", how: "Как",
        interval: "Каждый сервис проверяется каждые {n} с. Все проверки выполняются на том же сервере, где работают проекты. Новый проект попадает в этот список при размещении на сервере.",
        states: "Как определяется состояние",
        stateRules: [
          "Работает — при последней проверке ответ 2xx/3xx быстрее {ms} мс.",
          "Медленно — ответ есть, но медленнее {ms} мс.",
          "Сбой — нет ответа или ответ с ошибкой. После {down} неудачных проверок подряд автоматически открывается инцидент; {slow} минут замедления — инцидент с «незначительным влиянием».",
          "Инцидент закрывается автоматически после {rec} успешных проверок подряд.",
          "Неизвестно — за последние {stale} с нет результата проверки или проверка сама не дала результата. Отсутствие результата никогда не считается «работает».",
          "Telegram-боты, агенты и workers наблюдаются наравне с сайтами, даже без порта: отдельно проверяются процесс и соединение с серверами Telegram.",
          "Задачи по расписанию (резервные копии, сверка платежей и др.): ожидание следующего запуска — норма; если последний запуск завершился ошибкой или просрочен — сбой.",
          "Если у сервиса несколько проверок, берётся худший результат.",
        ],
        overall: "Правило общего статуса",
        overallRules: [
          "Подтверждённый сбой или замедление всегда показываются первыми.",
          "Если состояние хотя бы одного основного сервиса неизвестно, «Все сервисы работают» не пишется.",
          "Если данные мониторинга устарели или страница не смогла обновиться, нового подтверждения нет.",
          "Резервные копии, задачи по расписанию, SSL-сертификаты и диск на общий статус не влияют — они не связаны напрямую с работой пользователя, но проблема видна в их строке.",
          "Статус проекта — худший из статусов его сервисов. Автоматический инцидент открывается для каждого проекта отдельно.",
        ],
        uptime: "Как считается доступность",
        uptimeText: "Доступность = (время работы + время замедления) ÷ (работа + замедление + сбой). Время заранее объявленных технических работ в расчёт не входит и показывается отдельно. Время без данных не считается ни работой, ни сбоем — оно показывается отдельно как «Нет данных». Единый средний процент по всем проектам не выводится: только по сервисам или самое низкое значение.",
        nodata: "Интервалы без данных",
        nodataText: "Дни до запуска мониторинга — «Не наблюдалось». Пустые интервалы после запуска остаются «Нет данных». Если мониторинг не работал 5 минут и больше, при перезапуске это время записывается как сбой и открывается инцидент.",
        latency: "Источники времени ответа",
        latencyKinds: [
          ["HTTP-проверка изнутри сервера", "есть — это время ответа на странице"],
          ["С этого сервера через публичный домен / Cloudflare", "только в строке «Сеть и защита»: показывает, что Cloudflare ответил; ответ вроде 403 тоже значит, что сеть работает, но не доказывает работу приложения"],
          ["Независимая внешняя проверка с другой инфраструктуры", "пока нет"],
          ["Скорость в браузерах реальных пользователей", "не измеряется"],
        ],
        limits: "Ограничения",
        limitsList: [
          "Мониторинг работает на одном сервере с проектами. Если сервер полностью выключится, эта страница тоже не откроется, а сбой запишется позже, при перезапуске.",
          "Независимая внешняя проверка ещё не подключена, поэтому проблемы на пути через провайдеров или Cloudflare могут быть видны не полностью.",
          "Проверяются основные адреса каждого проекта; внутренние страницы и отдельные действия пользователей не проверяются.",
          "Для ботов проверяется соединение с Telegram, но не правильность ответов: собственного heartbeat-файла у ботов пока нет.",
          "Восстановление из резервной копии автоматически не проверяется; страница показывает только, что копия сделана и свежая.",
        ],
        tz: "Всё время — по Ташкенту (UTC+5); день начинается в 00:00.",
      },
      plannedTitle: "Ещё не включённые сервисы", plannedLead: "Есть в реестре, но на сервере ещё не запущены. Не наблюдаются и в общий статус не входят.",
      projectsTitle: "Проекты под наблюдением", projectsAside: "Проектов: {n} · сервисов: {c}",
      projectsLead: "Здесь каждый проект, запущенный на сервере. Статус — по последней проверке его сервисов.",
      projectCount: "Сервисов: {n}", projectOpen: "Открыть сайт",
      projectState: { ok: "Всё работает", warn: "Есть замедление", bad: "Есть сбой", unknown: "Не подтверждено" },
      factsTitle: "Общие сведения",
      fact: { since: "Мониторинг запущен", projects: "Проекты", components: "Сервисов под наблюдением", tls: "Ближайший срок SSL", interval: "Интервал проверок", every: "каждые {n} с", restart: "Последний перезапуск мониторинга", until: "до {d} ({n} дн.)", unknown: "нет данных" },
      openTitle: "Открытые данные",
      open: {
        json: "status.json — все данные страницы, обновляется каждую минуту (CORS открыт).",
        feed: "feed.xml — лента Atom с инцидентами и тех. работами (для RSS-ридеров).",
        badge: "badge.svg — значок общего статуса, можно разместить на сайте как картинку.",
        copy: "Скопировать адрес",
      },
      copied: "Скопировано", copyFailed: "Не удалось скопировать",
      faqTitle: "Вопросы и ответы",
      faqItems: [
        ["Сайт не открывается, а здесь всё зелёное. Почему?", "Мониторинг проверяет со стороны сервера. Проблема может быть у провайдера, в Wi-Fi или браузере: попробуйте другую сеть."],
        ["Когда здесь появится новый проект?", "В день размещения на сервере. Добавленный сервис начинает проверяться в течение минуты; более ранние дни остаются «Нет данных»."],
        ["Почему не показан процент за 90 дней?", "Мониторинг запущен недавно. Страница считает только реально наблюдавшееся время и открыто пишет покрытие."],
        ["Предупреждаете ли вы о тех. работах?", "Да. Плановые работы появляются вверху раздела «Статус» и в ленте Atom заранее."],
      ],
      footNote: "Время указано по Ташкенту (UTC+5).",
      announce: "Статус системы изменился: {s}",
      months: ["января", "февраля", "марта", "апреля", "мая", "июня", "июля", "августа", "сентября", "октября", "ноября", "декабря"],
      dur: { sec: "{n} с", lessMin: "меньше минуты", min: "{n} мин", hour: "{n} ч", day: "{n} д" },
    },
  };

  // ---------- state ----------
  const store = {
    get(key) { try { return window.localStorage.getItem(key); } catch { return null; } },
    set(key, value) { try { value == null ? window.localStorage.removeItem(key) : window.localStorage.setItem(key, value); } catch { /* private mode */ } },
  };
  const state = {
    lang: pickLanguage(), tab: "holat",
    q: "", kindFilter: "all", statusFilter: "all", holatPeriod: "24h", changed: [],
    collapsed: new Set((store.get("status-collapsed") || "").split(",").filter(Boolean)),
    data: null, error: false, fetchFailed: false, failures: 0, loadedAt: 0, okAt: 0,
    period: "24h", service: "", kind: "all", latency: "api",
    expanded: new Set(), openIncidents: new Set(), pendingIncident: null, lastAnnounced: null,
  };

  function pickLanguage() {
    const fromUrl = new URLSearchParams(location.search).get("lang");
    const saved = fromUrl || store.get("status-lang");
    if (saved === "uz" || saved === "ru") return saved;
    return (navigator.language || "").toLowerCase().startsWith("ru") ? "ru" : "uz";
  }

  // ---------- helpers ----------
  const $ = (id) => document.getElementById(id);
  const lookup = (lang, path) => path.split(".").reduce((node, key) => (node == null ? node : node[key]), I18N[lang]);
  function t(path, vars) {
    let value = lookup(state.lang, path);
    if (value == null) value = lookup("uz", path);
    if (typeof value === "string" && vars) value = value.replace(/\{(\w+)\}/g, (_, k) => (vars[k] ?? ""));
    return value ?? path;
  }
  const L = (pair) => (pair ? pair[state.lang] || pair.uz || "" : "");
  function h(tag, attrs, ...children) {
    const el = document.createElement(tag);
    for (const [key, value] of Object.entries(attrs || {})) {
      if (value == null || value === false) continue;
      if (key === "class") el.className = value;
      else if (key === "text") el.textContent = value;
      else if (key.startsWith("on")) el.addEventListener(key.slice(2), value);
      else el.setAttribute(key, value === true ? "" : value);
    }
    for (const child of children.flat(Infinity)) {
      if (child == null || child === false) continue;
      el.append(child instanceof Node ? child : document.createTextNode(String(child)));
    }
    return el;
  }
  const SVG_NS = "http://www.w3.org/2000/svg";
  function s(tag, attrs, ...children) {
    const el = document.createElementNS(SVG_NS, tag);
    for (const [key, value] of Object.entries(attrs || {})) if (value != null) el.setAttribute(key, value);
    for (const child of children.flat()) if (child) el.append(child instanceof Node ? child : document.createTextNode(child));
    return el;
  }
  /* Hairline icons: one 24-unit grid, outlines only, drawn with a fixed 1.25 px stroke
     whatever the icon's size (vector-effect: non-scaling-stroke in styles.css). A string
     is a path; {c} a circle (f: filled dot), {r} a rounded rect, {e} an ellipse. */
  const RING = { c: [12, 12, 9] };
  const ICON = {
    // status
    ok: [RING, "M8.4 12.4l2.4 2.4 4.8-5.1"],
    slow: [RING, "M12 7.5V12l3 1.8"],
    down: [RING, "M9.4 9.4l5.2 5.2M14.6 9.4l-5.2 5.2"],
    maint: ["M14.6 6.1a4.1 4.1 0 0 0-5.3 5.3l-5 5a1.75 1.75 0 0 0 2.5 2.5l5-5a4.1 4.1 0 0 0 5.3-5.3l-2.5 2.5-2.2-.3-.3-2.2 2.5-2.5Z"],
    unknown: [RING, "M9.7 9.6a2.35 2.35 0 0 1 4.6.6c0 1.6-2.3 1.9-2.3 3.3", { c: [12, 16.6, 0.85], f: true }],
    warn: ["M10.27 4.4 2.95 17.2a2 2 0 0 0 1.73 3h14.64a2 2 0 0 0 1.73-3L13.73 4.4a2 2 0 0 0-3.46 0Z", "M12 9.5v4", { c: [12, 16.7, 0.85], f: true }],
    // controls
    chev: ["M9.5 6.5 15 12l-5.5 5.5"],
    copy: [{ r: [8.5, 8.5, 12, 12, 2.5] }, "M15.5 8.5V6a2.5 2.5 0 0 0-2.5-2.5H6A2.5 2.5 0 0 0 3.5 6v7A2.5 2.5 0 0 0 6 15.5h2.5"],
    link: ["M10 14a4.5 4.5 0 0 0 6.4 0l3-3a4.5 4.5 0 0 0-6.4-6.4l-1 1", "M14 10a4.5 4.5 0 0 0-6.4 0l-3 3a4.5 4.5 0 0 0 6.4 6.4l1-1"],
    external: ["M8 16 16 8", "M9.5 8H16v6.5"],
    // tabs and sections
    pulse: ["M3 12h3.5l2.5-6.5 5 13 2.5-6.5H21"],
    history: ["M3.6 12a8.4 8.4 0 1 0 2.5-6", "M3.5 3.8v4.4h4.4", "M12 8v4l2.8 1.7"],
    info: [RING, "M12 11v5.2", { c: [12, 7.9, 0.85], f: true }],
    layers: ["M12 3.5 3.5 7.8 12 12l8.5-4.2L12 3.5Z", "M3.5 12 12 16.2l8.5-4.2", "M3.5 16.2 12 20.5l8.5-4.3"],
    bell: ["M6 16.5v-5.3a6 6 0 0 1 12 0v5.3l1.5 2H4.5l1.5-2Z", "M10 20.5a2 2 0 0 0 4 0"],
    gauge: ["M4.2 16.5a8.5 8.5 0 1 1 15.6 0", "M12 14.5l3.8-4.3", { c: [12, 14.5, 1.1], f: true }],
    calendar: [{ r: [3.5, 5, 17, 15.5, 2.5] }, "M3.5 10h17", "M8 3v4M16 3v4"],
    timer: [{ c: [12, 13.5, 7.5] }, "M12 10v3.5l2.2 1.4", "M9.5 3h5", "M18.4 6.6l1.4-1.4"],
    list: ["M9 6.5h11.5M9 12h11.5M9 17.5h11.5", { c: [4.6, 6.5, 0.95], f: true }, { c: [4.6, 12, 0.95], f: true }, { c: [4.6, 17.5, 0.95], f: true }],
    eye: ["M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12Z", { c: [12, 12, 2.8] }],
    grid: [{ r: [3.5, 3.5, 7, 7, 1.8] }, { r: [13.5, 3.5, 7, 7, 1.8] }, { r: [3.5, 13.5, 7, 7, 1.8] }, { r: [13.5, 13.5, 7, 7, 1.8] }],
    braces: ["M8.5 3.5H7.8a2.3 2.3 0 0 0-2.3 2.3v3.4L3.5 12l2 2.8v3.4a2.3 2.3 0 0 0 2.3 2.3h.7", "M15.5 3.5h.7a2.3 2.3 0 0 1 2.3 2.3v3.4l2 2.8-2 2.8v3.4a2.3 2.3 0 0 1-2.3 2.3h-.7"],
    help: [RING, "M9.7 9.6a2.35 2.35 0 0 1 4.6.6c0 1.6-2.3 1.9-2.3 3.3", { c: [12, 16.6, 0.85], f: true }],
    // services (component ids)
    website: [RING, "M3 12h18", "M12 3c2.4 2.5 3.6 5.5 3.6 9s-1.2 6.5-3.6 9c-2.4-2.5-3.6-5.5-3.6-9S9.6 5.5 12 3Z"],
    centers: ["M2.5 9.5 12 5l9.5 4.5L12 14 2.5 9.5Z", "M6.5 11.6v4.6c0 1.3 2.5 2.8 5.5 2.8s5.5-1.5 5.5-2.8v-4.6", "M21.5 9.5V15"],
    app: [{ r: [6.5, 2.5, 11, 19, 2.5] }, "M10.8 18.5h2.4"],
    api: ["M8.5 7.5 4 12l4.5 4.5", "M15.5 7.5 20 12l-4.5 4.5", "M13.6 5.5l-3.2 13"],
    bot: ["M20.5 3.5 3.5 10.4l6.8 3.3 3.3 6.8 6.9-17Z", "M10.3 13.7l10.2-10.2"],
    database: [{ e: [12, 6, 7.5, 2.7] }, "M4.5 6v12c0 1.5 3.4 2.7 7.5 2.7s7.5-1.2 7.5-2.7V6", "M4.5 12c0 1.5 3.4 2.7 7.5 2.7s7.5-1.2 7.5-2.7"],
    network: ["M12 3 4.5 6v5.6c0 4.4 3.1 8 7.5 9.4 4.4-1.4 7.5-5 7.5-9.4V6L12 3Z", "M9 12l2.2 2.2L15.2 10"],
    backups: [{ r: [3, 4, 18, 4.5, 1.5] }, "M4.8 8.5v9.7A1.8 1.8 0 0 0 6.6 20h10.8a1.8 1.8 0 0 0 1.8-1.8V8.5", "M10 12.5h4"],
    cart: ["M2.5 4h2.2l2.2 10.6a1.6 1.6 0 0 0 1.6 1.3h8.6a1.6 1.6 0 0 0 1.6-1.2L20.5 8H6", { c: [9.3, 19.6, 1.2] }, { c: [17, 19.6, 1.2] }],
    box: ["M12 3 3.8 7.2v9.6L12 21l8.2-4.2V7.2L12 3Z", "M3.8 7.2 12 11.4l8.2-4.2", "M12 11.4V21"],
    spark: ["M12 3.5c.6 3.8 2.7 5.9 6.5 6.5-3.8.6-5.9 2.7-6.5 6.5-.6-3.8-2.7-5.9-6.5-6.5 3.8-.6 5.9-2.7 6.5-6.5Z", "M18.5 15.5c.3 1.7 1.2 2.6 3 3-1.8.3-2.7 1.2-3 3-.3-1.8-1.2-2.7-3-3 1.8-.4 2.7-1.3 3-3Z"],
    disk: [{ r: [3, 13, 18, 7, 2] }, "M3.4 13.6 6 5.4A2 2 0 0 1 7.9 4h8.2A2 2 0 0 1 18 5.4l2.6 8.2", { c: [16.8, 16.5, 0.9], f: true }],
    server: [{ r: [3.5, 4, 17, 6.5, 1.8] }, { r: [3.5, 13.5, 17, 6.5, 1.8] }, { c: [7.2, 7.25, 0.9], f: true }, { c: [7.2, 16.75, 0.9], f: true }, "M11 7.25h6M11 16.75h6"],
    // facts and feeds
    flag: ["M5.5 21V4", "M5.5 4.5h11.5l-2.2 4 2.2 4H5.5"],
    refresh: ["M20 12a8 8 0 1 1-2.3-5.7", "M20.2 4v4.6h-4.6"],
    upload: ["M12 15.5v-11", "M7.5 9 12 4.5 16.5 9", "M4 15v3.5A1.5 1.5 0 0 0 5.5 20h13a1.5 1.5 0 0 0 1.5-1.5V15"],
    power: ["M12 3v8.5", "M7.1 5.8a8 8 0 1 0 9.8 0"],
    lock: [{ r: [5, 10.5, 14, 10, 2.5] }, "M8 10.5V7.5a4 4 0 0 1 8 0v3", "M12 14.5v2"],
    feed: ["M5 11a8 8 0 0 1 8 8", "M5 5a14 14 0 0 1 14 14", { c: [5.8, 18.2, 1.1], f: true }],
    badge: [{ r: [2.5, 7.5, 19, 9, 4.5] }, "M12 7.5v9"],
    flask: ["M9.5 3.5h5", "M10.5 3.5v5.6l-5.3 9A1.6 1.6 0 0 0 6.6 20.5h10.8a1.6 1.6 0 0 0 1.4-2.4l-5.3-9V3.5", "M7.6 15h8.8"],
    rollout: [RING, "M12 3a9 9 0 0 1 0 18Z"],
    sun: [{ c: [12, 12, 4] }, "M12 2.5v2M12 19.5v2M4.6 4.6 6 6M18 18l1.4 1.4M2.5 12h2M19.5 12h2M4.6 19.4 6 18M18 6l1.4-1.4"],
    moon: ["M20.5 14.2A8.5 8.5 0 0 1 9.8 3.5a8.5 8.5 0 1 0 10.7 10.7Z"],
  };
  function shape(p) {
    if (typeof p === "string") return s("path", { d: p });
    if (p.c) return s("circle", { cx: p.c[0], cy: p.c[1], r: p.c[2], class: p.f ? "fill" : null });
    if (p.r) return s("rect", { x: p.r[0], y: p.r[1], width: p.r[2], height: p.r[3], rx: p.r[4] });
    return s("ellipse", { cx: p.e[0], cy: p.e[1], rx: p.e[2], ry: p.e[3] });
  }
  const icon = (name, cls = "") => s("svg", { viewBox: "0 0 24 24", class: `icon ${cls}`.trim(), "aria-hidden": "true", focusable: "false" }, ...(ICON[name] || ICON.unknown).map(shape));
  /** A soft square tile that holds a hairline icon (services, facts, open data). */
  const tile = (name) => h("span", { class: "tile", "aria-hidden": "true" }, icon(name));
  const REDUCED = window.matchMedia("(prefers-reduced-motion: reduce)");
  const SERVICE_ICON = (component) => (ICON[component.icon] ? component.icon : ICON[component.id] ? component.id : "layers");
  // static markup: <el data-icon="name"> gets its icon once; texts stay in the inner [data-i18n]
  document.querySelectorAll("[data-icon]").forEach((el) => el.prepend(icon(el.dataset.icon, "icon--lead")));
  const STATUS_ICON = { operational: "ok", degraded: "slow", outage: "down", maintenance: "maint", unknown: "unknown" };
  const BANNER_ICON = { operational: "ok", degraded: "slow", partial_outage: "down", major_outage: "down", maintenance: "maint",
    partial_unknown: "unknown", no_data: "unknown", stale: "warn", fetch_failed: "warn", error: "warn", loading: "unknown" };
  const BANNER_TONE = { operational: "ok", degraded: "warn", partial_outage: "bad", major_outage: "bad", maintenance: "maint",
    partial_unknown: "warn", no_data: "muted", stale: "warn", fetch_failed: "warn", error: "bad", loading: "muted" };

  // ---------- time (always Tashkent) ----------
  const ms = (iso) => Date.parse(iso);
  const local = (value) => new Date((typeof value === "number" ? value : ms(value)) + TZ_MS);
  const pad = (n) => String(n).padStart(2, "0");
  const isoOf = (value) => new Date(value).toISOString();
  function fmtDay(y, m, d, withYear = false) {
    const month = t("months")[m - 1];
    return state.lang === "uz" ? `${d}-${month}${withYear ? `, ${y}` : ""}` : `${d} ${month}${withYear ? ` ${y}` : ""}`;
  }
  const fmtIsoDay = (day, withYear = false) => { const [y, m, d] = day.split("-").map(Number); return fmtDay(y, m, d, withYear); };
  const fmtTime = (value) => { const x = local(value); return `${pad(x.getUTCHours())}:${pad(x.getUTCMinutes())}`; };
  const fmtClock = (value) => { const x = local(value); return `${pad(x.getUTCHours())}:${pad(x.getUTCMinutes())}:${pad(x.getUTCSeconds())}`; };
  const dayOf = (value) => { const x = local(value); return `${x.getUTCFullYear()}-${pad(x.getUTCMonth() + 1)}-${pad(x.getUTCDate())}`; };
  const fmtDateTime = (value, withYear = false) => { const x = local(value); return `${fmtDay(x.getUTCFullYear(), x.getUTCMonth() + 1, x.getUTCDate(), withYear)}, ${fmtTime(value)}`; };
  const sameDay = (a, b) => a && b && dayOf(a) === dayOf(b);
  function fmtDuration(value) {
    const seconds = Math.max(0, Math.round(value / 1000));
    if (seconds < 60) return seconds > 0 ? t("dur.sec", { n: seconds }) : t("dur.lessMin");
    const minutes = Math.floor(seconds / 60);
    const days = Math.floor(minutes / 1440), hours = Math.floor((minutes % 1440) / 60), mins = minutes % 60;
    const parts = [];
    if (days) parts.push(t("dur.day", { n: days }));
    if (hours) parts.push(t("dur.hour", { n: hours }));
    if (mins && !days) parts.push(t("dur.min", { n: mins }));
    return parts.join(" ");
  }
  const fmtSeconds = (seconds) => (seconds > 0 ? fmtDuration(seconds * 1000) : "0");
  const fmtPercent = (value, digits = 2) => (value == null ? "—"
    : `${value >= 99.995 && value < 100 ? "99,99" : value.toLocaleString(state.lang === "ru" ? "ru-RU" : "uz-UZ", { minimumFractionDigits: value === 100 ? 0 : digits, maximumFractionDigits: digits })}%`.replace(/\s%$/, "%"));
  const fmtMs = (value) => (value == null ? "—" : Math.round(value).toLocaleString("en-US").replace(/,/g, " "));
  const now = () => Date.now();
  const names = (ids) => byCatalog(ids).map(componentName).join(", ");
  /** "EduTester — API": outside its project group a component name alone repeats across projects. */
  const fullName = (c) => { const g = state.data?.groups.find((x) => x.id === c.group); return g && L(g.name) ? `${L(g.name)} — ${L(c.name)}` : L(c.name); };
  const componentName = (id) => { const c = state.data?.components.find((x) => x.id === id); return c ? fullName(c) : id; };
  const byCatalog = (ids) => { const order = (state.data?.components || []).map((c) => c.id); return [...ids].sort((a, b) => order.indexOf(a) - order.indexOf(b)); };
  const updateLabel = (status) => (I18N.uz.update[status] ? t(`update.${status}`) : t("update.other"));

  // ---------- render: shell ----------
  function render() {
    const keep = rememberFocus();
    document.documentElement.lang = state.lang;
    document.title = t("title");
    document.querySelectorAll("[data-i18n]").forEach((el) => { el.textContent = t(el.dataset.i18n); });
    document.querySelectorAll("[data-i18n-label]").forEach((el) => el.setAttribute("aria-label", t(el.dataset.i18nLabel)));
    document.querySelectorAll("[data-lang]").forEach((el) => el.setAttribute("aria-pressed", String(el.dataset.lang === state.lang)));
    renderTabs();
    renderBanner();
    renderFilters();
    const data = state.data;
    if (!data) {
      if (!$("services").childElementCount) $("services").replaceChildren(...skeleton());
      restoreFocus(keep);
      return;
    }
    renderIncidents(data);
    state.changed = [];
    renderServices(data);
    announceChanges(data);
    renderRecent(data);
    renderHistoryView(data);
    renderInfo(data);
    restoreFocus(keep);
    followPendingIncident();
  }

  /** Shaped like the project tables, so nothing jumps when the data arrives. */
  function skeleton() {
    return [4, 3].map((rows) => h("div", { class: "proj skel", "aria-hidden": "true" },
      h("div", { class: "skel__bar" }), ...Array.from({ length: rows }, () => h("div", { class: "skel__row" }))));
  }
  /** Polite and short: only components whose state really changed, never every poll. */
  function announceChanges(data) {
    const changed = state.changed.map((id) => data.components.find((c) => c.id === id)).filter(Boolean);
    if (!changed.length) return;
    const list = changed.slice(0, 3).map((c) => `${fullName(c)}: ${t(`status.${c.status}`)}`).join("; ");
    $("announce").textContent = changed.length > 3 ? `${list}; +${changed.length - 3}` : list;
  }

  /** Re-rendering replaces nodes; put focus back on the "same" control afterwards. */
  function rememberFocus() {
    const el = document.activeElement;
    return el && el.dataset && el.dataset.key ? el.dataset.key : null;
  }
  function restoreFocus(key) {
    if (!key) return;
    const el = document.querySelector(`[data-key="${CSS.escape(key)}"]`);
    if (el && el !== document.activeElement) el.focus({ preventScroll: true });
  }

  // ---------- tabs and the address ----------
  function renderTabs() {
    for (const name of TABS) {
      const tab = $(`tab-${name}`);
      const selected = name === state.tab;
      tab.setAttribute("aria-selected", String(selected));
      tab.tabIndex = selected ? 0 : -1;
      $(`panel-${name}`).hidden = !selected;
    }
  }
  function route() {
    const hash = decodeURIComponent(location.hash.slice(1));
    const incident = /^incident-(\d+)$/.exec(hash);
    if (incident) {
      state.pendingIncident = Number(incident[1]);
      const active = state.data?.incidents.active.some((i) => i.id === state.pendingIncident)
        || state.data?.incidents.scheduled.some((i) => i.id === state.pendingIncident);
      state.tab = active ? "holat" : "tarix";
    } else {
      state.tab = TABS.includes(hash) ? hash : "holat"; // unknown hashes fall back quietly
    }
    renderTabs();
    if (state.data) followPendingIncident();
  }
  window.addEventListener("hashchange", route);
  $("tabs").addEventListener("keydown", (event) => {
    const moves = { ArrowLeft: -1, ArrowRight: 1, Home: -99, End: 99 };
    if (!(event.key in moves)) return;
    event.preventDefault();
    const index = Math.max(0, Math.min(TABS.length - 1, TABS.indexOf(state.tab) + moves[event.key]));
    location.hash = TABS[index];
    route();
    $(`tab-${TABS[index]}`).focus();
  });

  /** #incident-<id>: open it, widen the history filters if they hide it, and bring it into view. */
  function followPendingIncident() {
    const id = state.pendingIncident;
    if (id == null || !state.data) return;
    const all = [...state.data.incidents.active, ...state.data.incidents.scheduled, ...state.data.incidents.history];
    const incident = all.find((i) => i.id === id);
    state.pendingIncident = null;
    if (!incident) return;
    const live = incident.kind === "maintenance" ? incident.phase === "scheduled" || incident.phase === "in_progress" : incident.status !== "resolved";
    if (live && state.data.incidents.active.concat(state.data.incidents.scheduled).includes(incident)) state.tab = "holat";
    else if (state.tab === "holat") state.tab = "tarix";
    renderTabs();
    state.openIncidents.add(id);
    if (state.tab === "tarix") {
      state.period = "90d"; state.kind = "all"; state.service = "";
      renderHistoryView(state.data);
    } else {
      renderIncidents(state.data);
    }
    const target = document.querySelector(`[data-incident="${id}"]`);
    if (target) requestAnimationFrame(() => { target.scrollIntoView({ block: "start" }); target.classList.add("is-linked"); });
  }

  // ---------- overall state ----------
  /* The banner states the overall state (model.js overallView); the live indicator says how
     fresh the data is. Both come from last_check_at and the fetch result, never from a timer. */
  const BANNER_DETAIL = (view, data) => {
    if (!data) return "";
    if (view.state === "operational") return t("detail.operational");
    if (view.state === "stale") return t("detail.stale", { d: fmtDuration(now() - ms(data.last_check_at)) });
    if (view.state === "fetch_failed") return t("detail.fetch_failed", { t: data.last_check_at ? fmtTime(data.last_check_at) : "—" });
    if (view.state === "no_data") return t("detail.no_data");
    if (view.affected.length) return t("detail.affected", { list: names(view.affected) });
    if (view.unknown.length) return t("detail.unknown", { list: names(view.unknown) });
    return "";
  };
  function renderBanner() {
    const data = state.data;
    const view = M.overallView(data, { now: now(), fetchFailed: state.fetchFailed, error: state.error });
    document.body.dataset.overall = view.state;
    const banner = $("banner");
    banner.dataset.tone = BANNER_TONE[view.state] || "muted";
    banner.replaceChildren(...[
      h("span", { class: "banner__icon" }, icon(BANNER_ICON[view.state] || "unknown")),
      h("span", { class: "banner__text" },
        h("strong", { text: t(`banner.${view.state}`) }),
        h("span", { text: view.state === "error" ? t("detail.error") : BANNER_DETAIL(view, data) })),
      view.state === "error" || view.state === "fetch_failed"
        ? h("button", { type: "button", class: "button", "data-key": "retry", onclick: () => load(true), text: t("retry") }) : null,
    ].filter(Boolean));
    // live indicator: fresh only while the last probe is younger than stale_after_s and the last fetch worked
    const live = $("live");
    const key = !data ? (state.error ? "error" : "loading") : state.fetchFailed ? "failed" : M.isStale(data, now()) ? "stale" : "live";
    live.dataset.live = key;
    const last = data && data.last_check_at;
    $("live-text").textContent = {
      loading: t("live.loading"),
      error: t("live.error"),
      live: last ? t("live.live", { t: fmtClock(last), ago: fmtDuration(now() - ms(last)) }) : t("live.loading"),
      stale: last ? t("live.stale", { ago: fmtDuration(now() - ms(last)) }) : t("live.none"),
      failed: t("live.failed", { t: last ? fmtClock(last) : "—" }),
    }[key];
    $("notice").hidden = true;
    if (data && state.lastAnnounced !== view.state) {
      if (state.lastAnnounced != null) $("announce").textContent = t("announce", { s: t(`banner.${view.state}`) });
      state.lastAnnounced = view.state;
    }
  }

  // ---------- Holat: incidents ----------
  function incidentCard(incident, { scheduled = false } = {}) {
    const maintenance = incident.kind === "maintenance";
    const latest = incident.updates[incident.updates.length - 1];
    const open = state.openIncidents.has(incident.id);
    const status = maintenance ? incident.phase : incident.status;
    const facts = [
      [t("affects"), names(incident.components)],
      maintenance
        ? [t("window"), `${fmtDateTime(incident.started)} – ${sameDay(incident.started, incident.ended) ? fmtTime(incident.ended) : fmtDateTime(incident.ended)}${scheduled ? ` (${t("startsIn", { d: fmtDuration(ms(incident.started) - now()) })})` : ""}`]
        : [t("started"), `${fmtDateTime(incident.started)} · ${t("duration", { d: fmtDuration(now() - ms(incident.started)) })}`],
      [t("stateLabel"), updateLabel(status)],
      [t("lastUpdate"), latest ? fmtDateTime(latest.at) : "—"],
    ];
    const panelId = `incident-body-${incident.id}`;
    return h("article", { class: "incident", "data-impact": incident.impact, "data-incident": incident.id, id: `incident-${incident.id}` },
      h("div", { class: "incident__head" },
        h("span", { class: "incident__kind" }, icon(maintenance ? "maint" : incident.impact === "major" ? "down" : "slow"),
          scheduled ? t("scheduledMaint") : maintenance ? t("maintenance") : `${t("incident")} · ${t(`impactLabel.${incident.impact}`)}`),
        h("h3", { class: "incident__title", text: L(incident.title) }),
        h("p", { class: "incident__impact", text: t(`impact.${incident.impact}`) })),
      h("dl", { class: "incident__facts" }, facts.map(([k, v]) => h("div", {}, h("dt", { text: k }), h("dd", { class: "num", text: v })))),
      latest && L(latest.body) ? h("p", { class: "incident__latest", text: L(latest.body) }) : null,
      h("button", { type: "button", class: "button button--ghost", "aria-expanded": String(open), "aria-controls": panelId, "data-key": `inc-${incident.id}`,
        onclick: () => { open ? state.openIncidents.delete(incident.id) : state.openIncidents.add(incident.id); renderIncidents(state.data); } },
      open ? t("hide") : t("details"), icon("chev", open ? "is-open" : "")),
      open ? h("div", { id: panelId }, timeline(incident.updates)) : null);
  }
  function timeline(updates) {
    if (!updates.length) return h("p", { class: "muted", text: t("noUpdates") });
    return h("ol", { class: "timeline" }, updates.map((u) => h("li", {},
      h("div", { class: "timeline__meta" }, h("strong", { text: updateLabel(u.status) }), h("time", { class: "num", datetime: u.at, text: fmtDateTime(u.at) })),
      h("p", { class: "timeline__body", text: L(u.body) }))));
  }
  function renderIncidents(data) {
    const active = data.incidents.active;
    const scheduled = data.incidents.scheduled;
    const items = [...active.map((i) => incidentCard(i)), ...scheduled.map((i) => incidentCard(i, { scheduled: true }))];
    $("incidents").replaceChildren(...items);
    $("incidents-section").hidden = !items.length; // no "no active incident" line: nothing to show, nothing shown
  }

  // ---------- Holat: services ----------
  /* One block per project, one row per component. Rows are keyed by component id and kept
     between polls: a poll only changes the texts, the pill and the strip cells that differ,
     so focus, scroll, open details and hover stay where they are. */
  function statusPill(status) {
    return h("span", { class: "pill", "data-status": status }, icon(STATUS_ICON[status] || "unknown"), h("span", { text: t(`status.${status}`) }));
  }
  function setPill(pill, status) {
    if (pill.dataset.status === status && pill.dataset.lang === state.lang) return;
    pill.dataset.status = status;
    pill.dataset.lang = state.lang;
    pill.replaceChildren(icon(STATUS_ICON[status] || "unknown"), h("span", { text: t(`status.${status}`) }));
  }
  const setText = (el, text) => { if (el.textContent !== text) el.textContent = text; };
  function observedTotal(data, component) {
    const days = component.days.filter(Boolean);
    const seconds = days.reduce((acc, d) => acc.map((v, i) => v + d[i]), [0, 0, 0, 0]);
    return { seconds, observed: seconds.reduce((a, b) => a + b, 0), uptime: M.uptimeOf(seconds) };
  }
  const GROUP_TONE = { operational: "ok", maintenance: "maint", unknown: "unknown", degraded: "warn", outage: "bad" };
  const views = { groups: new Map(), rows: new Map(), entered: false };

  function renderFilters() {
    const box = $("filters");
    if (!box.childElementCount) {
      const search = h("input", { type: "search", class: "input", id: "q", "data-key": "q", autocomplete: "off", spellcheck: "false" });
      search.addEventListener("input", () => { state.q = search.value; applyFilters(); });
      search.addEventListener("keydown", (e) => { if (e.key === "Escape" && search.value) { search.value = ""; state.q = ""; applyFilters(); } });
      const kinds = h("div", { class: "chips", role: "group", id: "kind-chips" });
      const status = h("select", { id: "status-filter", "data-key": "status-filter" });
      status.addEventListener("change", () => { state.statusFilter = status.value; applyFilters(); });
      const period = h("div", { id: "holat-period" });
      box.append(
        h("label", { class: "field field--search" }, h("span", { class: "field__label", id: "q-label" }), icon("eye", "field__icon"), search),
        h("div", { class: "field field--kinds" }, h("span", { class: "field__label", id: "kinds-label" }), kinds),
        h("label", { class: "field" }, h("span", { class: "field__label", id: "status-label" }), h("span", { class: "select" }, status)),
        h("div", { class: "field" }, h("span", { class: "field__label", id: "period-label" }), period));
    }
    $("q").placeholder = t("filter.search");
    $("q").setAttribute("aria-label", t("filter.search"));
    setText($("q-label"), t("filter.searchLabel"));
    setText($("kinds-label"), t("filter.kind"));
    setText($("status-label"), t("filter.status"));
    setText($("period-label"), t("periodLabel"));
    $("kind-chips").setAttribute("aria-label", t("filter.kind"));
    $("kind-chips").replaceChildren(...Object.keys(M.KIND_FILTERS).map((key) => h("button", {
      type: "button", class: "chip", "aria-pressed": String(state.kindFilter === key), "data-key": `kind-${key}`,
      onclick: () => { state.kindFilter = key; renderFilters(); applyFilters(); }, text: t(`kindFilter.${key}`) })));
    const select = $("status-filter");
    select.replaceChildren(...Object.keys(M.STATUS_FILTERS).map((key) => h("option", { value: key, text: t(`statusFilter.${key}`) })));
    select.value = state.statusFilter;
    $("holat-period").replaceChildren(segmented("holat-period", PERIODS.map((p) => [p, t(`period.${p}`)]), state.holatPeriod,
      (p) => { state.holatPeriod = p; renderFilters(); renderServices(state.data); }, t("periodLabel")));
  }

  function renderServices(data) {
    $("services-aside").textContent = t("servicesAside");
    const box = $("services");
    if (box.querySelector(".skel")) box.replaceChildren();
    const seen = new Set();
    let index = 0;
    data.groups.forEach((group) => {
      const members = data.components.filter((c) => c.group === group.id);
      if (!members.length) return;
      seen.add(group.id);
      let view = views.groups.get(group.id);
      if (!view) {
        view = groupView(group);
        views.groups.set(group.id, view);
        if (views.entered) enter(view.root, 0);
      }
      if (box.children[index] !== view.root) box.insertBefore(view.root, box.children[index] || null);
      index += 1;
      updateGroup(view, data, group, members);
    });
    for (const [id, view] of views.groups) if (!seen.has(id)) { view.root.remove(); views.groups.delete(id); }
    for (const [id, row] of views.rows) if (!data.components.some((c) => c.id === id)) { row.root.remove(); views.rows.delete(id); }
    if (!views.entered) {
      views.entered = true;
      enter($("hero"), 0); enter($("banner"), 1); enter($("filters"), 2);
      [...box.children].forEach((el, i) => enter(el, 3 + i));
    }
    applyFilters(false);
    $("legend").replaceChildren(...["ok", "warn", "bad", "maint", "nodata"].map((k) => h("span", {}, h("i", { class: "swatch", "data-tone": k }), t(`legend.${k}`))));
  }
  /** First appearance only: a short rise, staggered. Never on a poll. */
  function enter(el, order) {
    if (!el || REDUCED.matches) return;
    el.style.setProperty("--i", order);
    el.classList.add("enter");
    el.addEventListener("animationend", () => el.classList.remove("enter"), { once: true });
  }

  function groupView(group) {
    const bodyId = `proj-${group.id}`;
    const head = h("button", { type: "button", class: "proj__head", "aria-controls": bodyId, "data-key": `proj-${group.id}` });
    const title = h("h3", { class: "proj__name" });
    const desc = h("p", { class: "proj__desc" });
    const count = h("span", { class: "proj__count num" });
    const pill = h("span", { class: "pill" });
    const link = h("a", { class: "icon-button proj__link", target: "_blank", rel: "noopener" }, icon("external"));
    head.append(icon("chev", "proj__chev"), h("span", { class: "proj__title" }, title, desc), count, pill);
    head.addEventListener("click", () => {
      state.collapsed.has(group.id) ? state.collapsed.delete(group.id) : state.collapsed.add(group.id);
      store.set("status-collapsed", [...state.collapsed].join(","));
      updateCollapse(view);
    });
    const columns = h("div", { class: "tbl__head", role: "row" });
    const table = h("div", { class: "tbl", role: "table" }, columns);
    const body = h("div", { class: "proj__body", id: bodyId }, h("div", { class: "proj__inner" }, table));
    const empty = h("p", { class: "proj__empty muted" });
    const root = h("section", { class: "proj", "data-group": group.id }, h("div", { class: "proj__bar" }, head, link), body);
    body.firstChild.append(empty);
    const view = { root, head, title, desc, count, pill, link, table, columns, body, empty, id: group.id };
    updateCollapse(view);
    return view;
  }
  function updateCollapse(view) {
    const closed = state.collapsed.has(view.id);
    view.head.setAttribute("aria-expanded", String(!closed));
    view.root.dataset.collapsed = closed ? "true" : "false";
    view.body.inert = closed;
  }
  function updateGroup(view, data, group, members) {
    setText(view.title, L(group.name));
    setText(view.desc, L(group.description));
    const status = M.groupStatus(data, group.id);
    view.root.dataset.tone = GROUP_TONE[status] || "unknown";
    setPill(view.pill, status);
    view.pill.setAttribute("aria-label", `${t("projectStateLabel")}: ${t(`status.${status}`)}`);
    if (group.url) {
      view.link.href = group.url;
      view.link.hidden = false;
      view.link.setAttribute("aria-label", `${t("projectOpen")}: ${L(group.name)}`);
      view.link.title = t("projectOpen");
    } else view.link.hidden = true;
    const cols = ["svc", "kind", "state", "uptime", "observed", "strip"];
    if (view.columns.dataset.lang !== state.lang || view.columns.dataset.period !== state.holatPeriod) {
      view.columns.dataset.lang = state.lang;
      view.columns.dataset.period = state.holatPeriod;
      view.columns.replaceChildren(...cols.map((c) => h("span", { role: "columnheader", class: `col col--${c}`,
        text: c === "uptime" ? t("col.uptimeFor", { p: t(`period.${state.holatPeriod}`) }) : t(`col.${c}`) })), h("span", { class: "col col--chev", "aria-hidden": "true" }));
    }
    members.forEach((component, index) => {
      let row = views.rows.get(component.id);
      if (!row) { row = rowView(component); views.rows.set(component.id, row); }
      const want = view.table.children[index + 1];
      if (want !== row.root) view.table.insertBefore(row.root, want || null);
      updateRow(row, data, component);
    });
  }

  function rowView(component) {
    const id = component.id;
    const detailId = `svc-${id}`;
    const toggle = h("button", { type: "button", class: "svc__toggle", "aria-controls": detailId, "data-key": `svc-${id}` });
    const tileBox = h("span", { class: "svc__tile" });
    const name = h("strong", { class: "svc__title" });
    const desc = h("span", { class: "svc__desc" });
    toggle.append(tileBox, h("span", { class: "svc__name" }, name, desc));
    const kind = h("span", { class: "tag tag--kind" });
    const pill = h("span", { class: "pill" });
    const uptime = h("strong", { class: "num" });
    const observed = h("span", { class: "num muted" });
    const strip = h("div", { class: "cells cells--row", tabindex: "0", role: "img", "data-key": `strip-${id}` });
    const chev = icon("chev", "svc__chev");
    const detail = h("div", { class: "svc__detail", id: detailId, role: "region" }, h("div", { class: "svc__detail-inner" }));
    const line = h("div", { class: "svc", role: "row" },
      h("span", { class: "cell cell--svc", role: "cell" }, toggle),
      h("span", { class: "cell cell--kind", role: "cell" }, kind),
      h("span", { class: "cell cell--state", role: "cell" }, pill),
      h("span", { class: "cell cell--uptime", role: "cell" }, h("span", { class: "cell__label" }), uptime),
      h("span", { class: "cell cell--observed", role: "cell" }, h("span", { class: "cell__label" }), observed),
      h("span", { class: "cell cell--strip", role: "cell" }, strip),
      h("span", { class: "cell cell--chev", "aria-hidden": "true" }, chev));
    const root = h("div", { class: "svc-wrap", "data-id": id }, line, detail);
    const flip = () => {
      state.expanded.has(id) ? state.expanded.delete(id) : state.expanded.add(id);
      updateRow(row, state.data, state.data.components.find((c) => c.id === id));
    };
    toggle.addEventListener("click", flip);
    line.addEventListener("click", (e) => { if (!e.target.closest("button, a, .cells")) flip(); });
    wireStrip(strip, id);
    const row = { root, line, toggle, tileBox, name, desc, kind, pill, uptime, observed, strip, detail, chev, id, status: null, icon: null };
    return row;
  }

  function stripTones(data, component) {
    const since = M.componentSince(data, component);
    return (component.recent || []).map((slot, i) => (slot ? M.slotTone(slot)
      : since != null && slotRange(data, i)[1] <= since ? "pre" : "nodata"));
  }
  function updateStrip(strip, tones) {
    if (strip.children.length !== tones.length) {
      strip.replaceChildren(...tones.map((tone) => h("i", { "data-tone": tone })));
      strip.style.setProperty("--count", Math.max(1, tones.length));
      return;
    }
    tones.forEach((tone, i) => { const cell = strip.children[i]; if (cell.dataset.tone !== tone) cell.dataset.tone = tone; });
  }
  /** Tooltips by mouse, keyboard (arrows, Home/End, Esc) and tap; content is read when shown. */
  function wireStrip(strip, id) {
    let current = -1;
    const content = (i) => {
      const data = state.data;
      const component = data.components.find((c) => c.id === id);
      const [a, b] = slotRange(data, i);
      const tone = strip.children[i]?.dataset.tone;
      const slot = component.recent[i] || (tone === "pre" ? "pre" : "nodata");
      const overlapping = [...data.incidents.active, ...data.incidents.history].filter((x) => x.components.includes(id)
        && ms(x.started) < b && (x.ended ? ms(x.ended) : now()) >= a);
      return [h("div", { class: "tip__title num", text: `${fmtTime(a)}–${fmtTime(b)}` }), h("div", { text: t(`slot.${slot}`) }),
        overlapping.length ? h("ul", { class: "tip__list" }, overlapping.map((x) => h("li", { "data-impact": x.impact, text: L(x.title) }))) : null];
    };
    const select = (index) => {
      const n = strip.children.length;
      if (!n) return;
      current = Math.max(0, Math.min(n - 1, index));
      strip.querySelectorAll(".is-current").forEach((el) => el.classList.remove("is-current"));
      strip.children[current].classList.add("is-current");
      showTip(strip.children[current], content(current));
    };
    const clear = () => { current = -1; strip.querySelectorAll(".is-current").forEach((el) => el.classList.remove("is-current")); hideTip(); };
    const indexAt = (x) => { const r = strip.getBoundingClientRect(); return Math.floor(((x - r.left) / r.width) * strip.children.length); };
    strip.addEventListener("pointermove", (e) => { if (e.pointerType === "mouse") select(indexAt(e.clientX)); });
    strip.addEventListener("pointerdown", (e) => select(indexAt(e.clientX)));
    strip.addEventListener("pointerleave", (e) => { if (e.pointerType === "mouse") clear(); });
    strip.addEventListener("focus", () => select(strip.children.length - 1));
    strip.addEventListener("blur", clear);
    strip.addEventListener("keydown", (e) => {
      const moves = { ArrowLeft: -1, ArrowRight: 1, Home: -1e9, End: 1e9 };
      if (e.key === "Escape") { clear(); return; }
      if (!(e.key in moves)) return;
      e.preventDefault();
      select(current < 0 ? strip.children.length - 1 : current + moves[e.key]);
    });
  }

  function updateRow(row, data, component) {
    const open = state.expanded.has(component.id);
    const name = L(component.name);
    setText(row.name, name);
    setText(row.desc, L(component.description));
    const iconName = SERVICE_ICON(component);
    if (row.icon !== iconName) { row.icon = iconName; row.tileBox.replaceChildren(tile(iconName)); }
    setText(row.kind, t(`skind.${component.kind}`));
    row.kind.dataset.kind = component.kind;
    if (row.status && row.status !== component.status) {
      row.root.classList.remove("is-changed");
      void row.root.offsetWidth; // restart the one-shot highlight
      row.root.classList.add("is-changed");
      state.changed.push(component.id);
    }
    row.status = component.status;
    row.root.dataset.status = component.status;
    setPill(row.pill, component.status);
    const stats = M.periodStats(data, component, state.holatPeriod, now());
    setText(row.line.querySelector(".cell--uptime .cell__label"), t("col.uptime"));
    setText(row.line.querySelector(".cell--observed .cell__label"), t("col.observed"));
    setText(row.uptime, stats.observed ? fmtPercent(stats.uptime) : "—");
    setText(row.observed, stats.observed ? fmtSeconds(stats.observed) : t("observedNone"));
    row.uptime.title = stats.observed ? "" : t("noUptimeYet");
    updateStrip(row.strip, stripTones(data, component));
    row.strip.setAttribute("aria-label", `${name}: ${t("svc.strip")}`);
    row.toggle.setAttribute("aria-expanded", String(open));
    row.toggle.setAttribute("aria-label", `${fullName(component)}: ${t(`status.${component.status}`)}. ${open ? t("svc.close") : t("svc.open")}`);
    row.root.dataset.open = open ? "true" : "false";
    const inner = row.detail.firstChild;
    if (open) inner.replaceChildren(...serviceDetail(data, component));
    else if (inner.childElementCount) {
      const done = () => { if (!state.expanded.has(component.id)) inner.replaceChildren(); };
      REDUCED.matches ? done() : setTimeout(done, 260);
    }
    row.detail.inert = !open;
  }

  /** Hides rows and projects the filters exclude; a poll keeps them applied. */
  function applyFilters(announce = true) {
    const data = state.data;
    if (!data) return;
    const filter = { q: state.q, kind: state.kindFilter, status: state.statusFilter };
    let shown = 0;
    for (const [groupId, view] of views.groups) {
      const members = data.components.filter((c) => c.group === groupId);
      let visible = 0;
      for (const c of members) {
        const ok = M.matches(data, c, filter);
        const row = views.rows.get(c.id);
        if (row) row.root.hidden = !ok;
        visible += ok;
      }
      shown += visible;
      view.root.hidden = visible === 0;
      const filtered = filter.q.trim() || filter.kind !== "all" || filter.status !== "all";
      setText(view.count, filtered ? t("countFiltered", { n: visible, total: members.length }) : t("count", { n: members.length }));
    }
    const box = $("services");
    let empty = box.querySelector(".projects__empty");
    if (!shown) {
      if (!empty) { empty = h("p", { class: "projects__empty quiet" }); box.append(empty); }
      empty.replaceChildren(icon("eye"), t("filter.none"));
    } else if (empty) empty.remove();
    if (announce) $("filter-result").textContent = t("filter.result", { n: shown });
  }

  function serviceDetail(data, component) {
    const since = M.componentSince(data, component);
    const day = M.periodStats(data, component, "24h", now());
    const span24 = since == null ? 0 : Math.min(86400, (now() - since) / 1000);
    const nodata24 = Math.max(0, span24 - day.observed);
    const total = observedTotal(data, component);
    const related = M.incidentsIn(data, "90d", { service: component.id }, now()).slice(0, 4);
    const timed = ["operational", "degraded", "outage"].includes(component.status) && component.since;
    const latency = component.latency_today_ms;
    const facts = [
      [t("svc.since"), timed ? `${t(`status.${component.status}`)} · ${t("svc.sinceText", { d: fmtDateTime(component.since) })}` : t(`status.${component.status}`)],
      [t("svc.lastCheck"), data.last_check_at ? `${fmtClock(data.last_check_at)} · ${t("ago", { d: fmtDuration(now() - ms(data.last_check_at)) })}` : "—"],
      [t("svc.monitoredSince"), since ? fmtDateTime(since, true) : t("observedNone")],
      [t("svc.coverage24"), since ? `${Math.round(100 * Math.min(1, day.observed / Math.max(1, span24)))}% · ${fmtSeconds(day.observed)}` : "—"],
      [t("svc.latency"), latency != null ? `${fmtMs(latency)} ms` : t("svc.noLatency")],
      [t("svc.criticality"), t(`criticality.${component.criticality}`)],
    ];
    if (component.used_by.length) {
      facts.push([t("svc.usedBy"), component.used_by.map((g) => L(data.groups.find((x) => x.id === g)?.name) || g).join(", ")]);
    }
    const checkStates = component.checks.length ? component.checks : [{ kind: component.probe || "unknown", state: null }];
    const numbers = (title, stats, nodata) => h("div", { class: "figures" }, h("h4", { text: title }),
      h("dl", {},
        figure(t("svc.uptime"), fmtPercent(stats.uptime)),
        figure(t("svc.down"), fmtSeconds(stats.down)),
        figure(t("svc.slow"), fmtSeconds(stats.slow)),
        figure(t("svc.maint"), fmtSeconds(stats.maint)),
        nodata != null ? figure(t("svc.nodata"), fmtSeconds(nodata)) : null));
    return [
      h("dl", { class: "pairs" }, facts.map(([k, v]) => h("div", {}, h("dt", { text: k }), h("dd", { text: v })))),
      h("div", { class: "checks" }, h("h4", { text: t("svc.checks") }),
        h("ul", { class: "checks__list" }, checkStates.map((c) => h("li", { class: "check", "data-state": c.state || "none" },
          icon(c.state === "up" ? "ok" : c.state === "down" ? "down" : c.state === "degraded" ? "slow" : "unknown"),
          h("span", { class: "check__main" },
            h("strong", { text: t(`probe.${c.kind}`) || c.kind }),
            h("span", { class: "muted", text: t(`limit.${c.kind}`) || "" })),
          h("span", { class: "check__state", text: c.state ? t(`checkState.${c.state}`) : t("checkState.none") }))))),
      h("div", { class: "svc-detail__numbers" },
        numbers(t("svc.day"), day, nodata24),
        numbers(t("svc.total"), { uptime: total.uptime, down: total.seconds[2], slow: total.seconds[1], maint: total.seconds[3] }, null)),
      h("div", {}, h("h4", { text: t("svc.related") }),
        related.length ? h("ul", { class: "links" }, related.map((i) => h("li", {},
          h("a", { href: `#incident-${i.id}`, "data-key": `rel-${component.id}-${i.id}`, text: `${L(i.title)} · ${fmtDateTime(i.started)}` })))) : h("p", { class: "muted", text: t("svc.noRelated") })),
    ];
  }
  const figure = (label, value) => h("div", {}, h("dt", { text: label }), h("dd", { class: "num", text: value }));

  function slotRange(data, index) {
    const start = ms(data.recent.start), step = (data.recent.bucket_s || 900) * 1000;
    return [start + index * step, start + (index + 1) * step];
  }
  /** Tarix → 24 h timeline: the same slots as the Holat strip, with an hour axis. */
  function interactiveSlots(data, component, label) {
    const slots = component.recent;
    const tones = stripTones(data, component);
    const row = cellRow(tones, `${label || fullName(component)}: ${t("svc.strip")}`, (i) => {
      const [a, b] = slotRange(data, i);
      const key = slots[i] || (tones[i] === "pre" ? "pre" : "nodata");
      return [h("div", { class: "tip__title num", text: `${fmtTime(a)}–${fmtTime(b)}` }), h("div", { text: t(`slot.${key}`) })];
    }, `slots-${component.id}`);
    const axis = h("div", { class: "axis num" });
    for (let i = 0; i <= slots.length; i += slots.length / 4) {
      const label2 = h("span", { text: fmtTime(slotRange(data, Math.min(i, slots.length - 1))[i === slots.length ? 1 : 0]) });
      label2.style.setProperty("--at", `${(i / slots.length) * 100}%`);
      axis.append(label2);
    }
    return h("div", { class: "strip-block" }, row, axis);
  }

  /** A row of cells with tooltips by mouse, keyboard (arrows) and tap. */
  function cellRow(tones, label, content, key) {
    const row = h("div", { class: "cells", tabindex: "0", role: "img", "aria-label": label, "data-key": key });
    tones.forEach((tone) => row.append(h("i", { "data-tone": tone })));
    row.style.setProperty("--count", tones.length);
    let current = -1;
    const select = (index) => {
      current = Math.max(0, Math.min(tones.length - 1, index));
      row.querySelectorAll(".is-current").forEach((el) => el.classList.remove("is-current"));
      const cell = row.children[current];
      cell.classList.add("is-current");
      showTip(cell, content(current));
    };
    const clear = () => { row.querySelectorAll(".is-current").forEach((el) => el.classList.remove("is-current")); hideTip(); };
    const indexAt = (x) => { const r = row.getBoundingClientRect(); return Math.floor(((x - r.left) / r.width) * tones.length); };
    row.addEventListener("pointermove", (e) => { if (e.pointerType === "mouse") select(indexAt(e.clientX)); });
    row.addEventListener("pointerdown", (e) => select(indexAt(e.clientX)));
    row.addEventListener("pointerleave", (e) => { if (e.pointerType === "mouse") clear(); });
    row.addEventListener("focus", () => select(tones.length - 1));
    row.addEventListener("blur", clear);
    row.addEventListener("keydown", (e) => {
      const moves = { ArrowLeft: -1, ArrowRight: 1, Home: -1e9, End: 1e9 };
      if (e.key === "Escape") { clear(); return; }
      if (!(e.key in moves)) return;
      e.preventDefault();
      select(current < 0 ? tones.length - 1 : current + moves[e.key]);
    });
    return row;
  }

  // ---------- tooltip ----------
  const tip = $("tip");
  function showTip(anchor, content) {
    tip.replaceChildren(...content);
    tip.hidden = false;
    const rect = anchor.getBoundingClientRect();
    const box = tip.getBoundingClientRect();
    const margin = 8;
    let left = rect.left + rect.width / 2 - box.width / 2;
    left = Math.max(margin, Math.min(left, window.innerWidth - box.width - margin));
    let top = rect.top - box.height - 8;
    if (top < margin) top = Math.min(rect.bottom + 8, window.innerHeight - box.height - margin);
    tip.style.left = `${left}px`;
    tip.style.top = `${Math.max(margin, top)}px`;
  }
  function hideTip() { tip.hidden = true; }
  document.addEventListener("pointerdown", (e) => { if (!e.target.closest(".cells, .chart svg")) hideTip(); });
  window.addEventListener("scroll", hideTip, { passive: true });

  // ---------- Holat: last 24 h ----------
  function renderRecent(data) {
    const list = M.incidentsIn(data, "24h", {}, now());
    $("recent").replaceChildren(list.length ? h("ul", { class: "list" }, list.map((i) => h("li", { class: "row" },
      h("span", { class: "dot", "data-impact": i.impact, "aria-hidden": "true" }),
      h("span", { class: "row__main" },
        h("a", { href: `#incident-${i.id}`, text: L(i.title) }),
        h("span", { class: "muted num", text: `${fmtDateTime(i.started)}${i.ended ? ` – ${fmtTime(i.ended)} · ${fmtDuration(ms(i.ended) - ms(i.started))}` : ` · ${t("ongoing")}`} · ${names(i.components)}` })),
      h("span", { class: "tag", "data-impact": i.impact, text: updateLabel(i.kind === "maintenance" ? i.phase : i.status) }))))
      : h("p", { class: "quiet" }, icon("ok"), t("noRecent")));
    $("holat-note").textContent = t("holatNote");
  }

  // ---------- Tarix ----------
  function segmented(name, options, value, onPick, label) {
    return h("div", { class: "segmented", role: "group", "aria-label": label },
      options.map(([key, text]) => h("button", { type: "button", class: "segmented__item", "aria-pressed": String(key === value), "data-key": `${name}-${key}`,
        onclick: () => onPick(key), text })));
  }
  /** Components the Tarix filters leave: the chosen project (or all). */
  const historyPool = (data) => data.components.filter((c) => !state.project || c.group === state.project);
  /** Incidents for Tarix: period, kind and service as before, plus the project. */
  function historyIncidents(data) {
    const ids = new Set(historyPool(data).map((c) => c.id));
    return M.incidentsIn(data, state.period, { service: state.service, kind: state.kind }, now())
      .filter((i) => !state.project || i.components.some((c) => ids.has(c)));
  }
  function renderHistoryView(data) {
    if (state.project && !data.groups.some((g) => g.id === state.project)) state.project = "";
    const projects = h("select", { "data-key": "project-filter", "aria-label": t("projectLabel") },
      h("option", { value: "", text: t("allProjects") }),
      data.groups.filter((g) => data.components.some((c) => c.group === g.id)).map((g) => h("option", { value: g.id, text: L(g.name) })));
    projects.value = state.project;
    projects.addEventListener("change", () => { state.project = projects.value; state.service = ""; renderHistoryView(state.data); });
    const pool = historyPool(data);
    const select = h("select", { "data-key": "service-filter", "aria-label": t("serviceLabel") },
      h("option", { value: "", text: t("allServices") }),
      pool.map((c) => h("option", { value: c.id, text: fullName(c) })));
    select.value = pool.some((c) => c.id === state.service) ? state.service : "";
    if (!select.value) state.service = "";
    select.addEventListener("change", () => { state.service = select.value; renderHistoryView(state.data); });
    $("history-controls").replaceChildren(
      h("div", { class: "toolbar__item" }, h("span", { class: "toolbar__label", text: t("periodLabel") }),
        segmented("period", PERIODS.map((p) => [p, t(`period.${p}`)]), state.period, (p) => { state.period = p; renderHistoryView(state.data); }, t("periodLabel"))),
      h("label", { class: "toolbar__item" }, h("span", { class: "toolbar__label", text: t("projectLabel") }), h("span", { class: "select" }, projects)),
      h("label", { class: "toolbar__item" }, h("span", { class: "toolbar__label", text: t("serviceLabel") }), h("span", { class: "select" }, select)),
      h("div", { class: "toolbar__item" }, h("span", { class: "toolbar__label", text: t("kindLabel") }),
        segmented("kind", ["all", "major", "minor", "maintenance"].map((k) => [k, t(`kind.${k}`)]), state.kind, (k) => { state.kind = k; renderHistoryView(state.data); }, t("kindLabel"))));
    renderCoverage(data);
    renderKpis(data);
    renderAvailability(data);
    renderTimeline(data);
    renderLatency(data);
    renderHistory(data);
  }
  const selected = (data) => data.components.find((c) => c.id === state.service) || null;
  function coverageOf(data) {
    const pool = selected(data) ? [selected(data)] : historyPool(data).filter((c) => c.in_overall);
    return pool.map((c) => M.periodStats(data, c, state.period, now())).reduce((best, x) => (!best || x.observed > best.observed ? x : best), null);
  }
  function renderCoverage(data) {
    const cover = coverageOf(data);
    const text = t("coverage", { period: t(`period.${state.period}`), observed: fmtSeconds(cover ? cover.observed : 0), pct: fmtPercent(cover ? cover.coverage * 100 : 0, 1) })
      + (cover && cover.coverage < 0.99 && data.monitoring_since ? t("coverageSince", { d: fmtDateTime(data.monitoring_since, true) }) : "");
    const el = $("coverage");
    el.textContent = text;
    el.dataset.partial = cover && cover.coverage < 0.99 ? "true" : "false";
  }
  function renderKpis(data) {
    const one = selected(data);
    const kpi = (label, value, hint, name) => h("div", { class: "kpi" }, h("dt", {}, icon(name, "kpi__icon"), h("span", { text: label })),
      h("dd", {}, h("span", { class: "kpi__value num", text: value }), hint ? h("span", { class: "kpi__hint", text: hint }) : null));
    const incidents = historyIncidents(data);
    const cover = coverageOf(data);
    let uptime, down;
    if (one) {
      const stats = M.periodStats(data, one, state.period, now());
      uptime = kpi(t("kpi.uptime"), stats.uptime == null ? t("kpi.noData") : fmtPercent(stats.uptime), t("kpi.uptimeHint"), "gauge");
      down = kpi(t("kpi.down"), stats.observed ? fmtSeconds(stats.down) : t("kpi.noData"), L(one.name), "timer");
    } else {
      const worst = M.worstUptime(data, state.period, now(), historyPool(data).map((c) => c.id));
      uptime = kpi(t("kpi.uptimeWorst"), worst ? fmtPercent(worst.uptime) : t("kpi.noData"), worst ? componentName(worst.id) : t("kpi.uptimeHint"), "gauge");
      let longest = null;
      for (const c of historyPool(data)) { const st = M.periodStats(data, c, state.period, now()); if (st.observed && (!longest || st.down > longest.down)) longest = { id: c.id, down: st.down }; }
      down = kpi(t("kpi.downWorst"), longest ? fmtSeconds(longest.down) : t("kpi.noData"), longest && longest.down ? componentName(longest.id) : null, "timer");
    }
    $("kpis").replaceChildren(uptime, down,
      kpi(t("kpi.incidents"), String(incidents.length), t("kpi.incidentsHint"), "bell"),
      kpi(t("kpi.coverage"), cover ? fmtPercent(cover.coverage * 100, 1) : "—", t("kpi.coverageHint"), "eye"));
  }
  function renderAvailability(data) {
    const cols = ["uptime", "down", "slow", "maint", "nodata"];
    const since = data.monitoring_since ? ms(data.monitoring_since) : null;
    const rows = historyPool(data).map((c) => {
      const st = M.periodStats(data, c, state.period, now());
      const start = M.componentSince(data, c) ?? since;
      const watched = start == null ? 0 : Math.min(st.total, (now() - start) / 1000);
      const nodata = Math.max(0, watched - st.observed);
      const values = [fmtPercent(st.uptime), st.observed ? fmtSeconds(st.down) : "—", st.observed ? fmtSeconds(st.slow) : "—", st.observed ? fmtSeconds(st.maint) : "—", fmtSeconds(nodata)];
      return h("tr", { "data-selected": state.service === c.id ? "true" : null },
        h("th", { scope: "row" }, statusDot(c.status), fullName(c)),
        values.map((v, i) => h("td", { class: "num", "data-col": cols[i], text: v })));
    });
    $("availability").replaceChildren(h("table", { class: "table" },
      h("caption", { class: "sr-only", text: `${t("availabilityTitle")} — ${t(`period.${state.period}`)}` }),
      h("thead", {}, h("tr", {}, h("th", { scope: "col", text: t("table.service") }), cols.map((k) => h("th", { scope: "col", class: "num", text: t(`table.${k}`) })))),
      h("tbody", {}, rows)));
  }
  const statusDot = (status) => h("span", { class: "dot", "data-status": status, "aria-hidden": "true" });

  function renderTimeline(data) {
    const pool = selected(data) ? [selected(data)] : historyPool(data);
    const first = M.firstObservedDay(data);
    const n = M.PERIODS[state.period];
    $("timeline-aside").textContent = state.period === "24h" ? t("timelineAside.24h") : t("timelineAside.day");
    const rows = pool.map((c) => {
      let cells;
      if (state.period === "24h") {
        cells = c.recent && data.recent?.start ? interactiveSlots(data, c) : h("p", { class: "muted", text: t("kpi.noData") });
      } else {
        const offset = data.days.length - n;
        const keys = data.days.slice(-n);
        const days = c.days.slice(-n);
        const since = M.componentSince(data, c);
        const firstKey = since != null ? dayOf(since) : null;  // days before this component was first seen
        const tones = days.map((d, i) => (offset + i < first || (firstKey && keys[i] < firstKey) ? "pre" : M.dayTone(d)));
        cells = h("div", { class: "strip-block" }, cellRow(tones, `${fullName(c)}: ${t(`period.${state.period}`)}`, (i) => dayTip(data, c, days[i], keys[i], tones[i]), `days-${c.id}-${state.period}`),
          h("div", { class: "axis axis--ends num" }, h("span", { text: fmtIsoDay(keys[0]) }), h("span", { text: fmtIsoDay(keys[keys.length - 1]) })));
      }
      return h("div", { class: "trow" }, h("div", { class: "trow__name" }, statusDot(c.status), h("span", { text: fullName(c) })), cells);
    });
    $("timeline").replaceChildren(...rows);
    $("timeline-legend").replaceChildren(...["ok", "soft", "warn", "bad", "maint", "nodata", "pre"].map((k) => h("span", {}, h("i", { class: "swatch", "data-tone": k }), t(`legend.${k}`))));
  }
  function dayTip(data, component, day, key, tone) {
    const out = [h("div", { class: "tip__title", text: fmtIsoDay(key, true) })];
    if (tone === "pre") { out.push(h("div", { text: t("slot.pre") })); return out; }
    if (!day) { out.push(h("div", { text: t("slot.nodata") })); return out; }
    const [, slow, down, maint] = day;
    out.push(h("div", {}, `${t("svc.uptime")}: `, h("strong", { class: "num", text: fmtPercent(M.uptimeOf(day)) })));
    if (down) out.push(h("div", {}, `${t("svc.down")}: `, h("strong", { text: fmtSeconds(down) })));
    if (slow) out.push(h("div", {}, `${t("svc.slow")}: `, h("strong", { text: fmtSeconds(slow) })));
    if (maint) out.push(h("div", {}, `${t("svc.maint")}: `, h("strong", { text: fmtSeconds(maint) })));
    const start = ms(`${key}T00:00:00+05:00`), end = start + 86_400_000;
    const incidents = [...data.incidents.active, ...data.incidents.history].filter((i) => i.components.includes(component.id)
      && ms(i.started) < end && (i.ended ? ms(i.ended) : now()) >= start);
    if (incidents.length) out.push(h("ul", { class: "tip__list" }, incidents.map((i) => h("li", { "data-impact": i.impact, text: L(i.title) }))));
    return out;
  }

  function renderLatency(data) {
    const latency = data.latency || {};
    const one = selected(data);
    const measured = data.components.map((c) => c.id).filter((id) => latency.series && latency.series[id]);
    if (one) state.latency = one.id;
    else if (!measured.includes(state.latency)) state.latency = measured[0] || "";
    const pick = $("latency-pick");
    pick.replaceChildren(...(one ? [] : measured.map((id) => h("button", { type: "button", class: "segmented__item", "aria-pressed": String(id === state.latency), "data-key": `lat-${id}`,
      onclick: () => { state.latency = id; renderLatency(state.data); }, text: componentName(id) }))));
    pick.hidden = Boolean(one);
    const box = $("latency");
    const id = state.latency;
    if (!latency.series || !latency.series[id]) {
      box.replaceChildren(h("p", { class: "muted", text: t("latencyNoService") }), h("p", { class: "source", text: t("latencySource") }));
      return;
    }
    const stat = (label, value, unit = "ms") => h("div", {}, h("dt", { text: label }), h("dd", { class: "num" }, value == null ? "—" : fmtMs(value), value == null || !unit ? null : h("small", { text: ` ${unit}` })));
    let points, extra = null, labelOf, statsEl, note;
    if (state.period === "24h") {
      points = latency.series[id];
      extra = latency.p95 && latency.p95[id];
      const start = ms(latency.start), step = (latency.bucket_s || 900) * 1000;
      labelOf = (i) => `${fmtTime(start + i * step)}–${fmtTime(start + (i + 1) * step)}`;
      const st = M.latencyStats(data, id);
      statsEl = h("dl", { class: "stats" }, stat(t("stat.n"), st.n, null), stat(t("stat.p50"), st.p50), stat(t("stat.p95"), st.p95), stat(t("stat.p99"), st.p99), stat(t("stat.min"), st.min));
      note = [st.enough ? null : h("p", { class: "muted", text: t("notEnough", { n: st.n, min: latency.min_samples || 30 }) }),
        h("p", { class: "muted", text: t("latency24", { n: latency.min_bucket_samples || 10 }) })];
    } else {
      const n = M.PERIODS[state.period];
      points = (latency.daily && latency.daily[id] ? latency.daily[id] : []).slice(-n);
      const keys = data.days.slice(-n);
      labelOf = (i) => fmtIsoDay(keys[i], true);
      const values = points.filter((v) => v != null);
      statsEl = h("dl", { class: "stats" }, stat(t("stat.days"), values.length, null), stat(t("stat.lo"), values.length ? Math.min(...values) : null), stat(t("stat.hi"), values.length ? Math.max(...values) : null));
      note = [h("p", { class: "muted", text: t("latencyDaily") })];
    }
    if (points.filter((v) => v != null).length < 1) {
      box.replaceChildren(statsEl, h("p", { class: "muted", text: t("latencyNone") }), h("p", { class: "source", text: t("latencySource") }));
      return;
    }
    const holder = h("div", { class: "chart" });
    const rows = points.map((v, i) => (v == null ? null : h("tr", {}, h("td", { class: "num", text: labelOf(i) }), h("td", { class: "num", text: fmtMs(v) }),
      extra ? h("td", { class: "num", text: fmtMs(extra[i]) }) : null))).filter(Boolean);
    const table = h("details", { class: "datatable" }, h("summary", { text: t("asTable") }),
      h("div", { class: "table-wrap" }, h("table", { class: "table table--compact" },
        h("thead", {}, h("tr", {}, h("th", { scope: "col", text: t("colTime") }), h("th", { scope: "col", class: "num", text: state.period === "24h" ? `${t("line.median")}, ms` : `${t("line.daily")}, ms` }),
          extra ? h("th", { scope: "col", class: "num", text: "p95, ms" }) : null)),
        h("tbody", {}, rows))));
    const legend = h("div", { class: "legend" }, h("span", {}, h("i", { class: "swatch swatch--line" }), state.period === "24h" ? t("line.median") : t("line.daily")),
      extra && extra.some((v) => v != null) ? h("span", {}, h("i", { class: "swatch swatch--dash" }), t("line.p95")) : null);
    box.replaceChildren(statsEl, holder, legend, ...note, h("p", { class: "source", text: t("latencySource") }), table);
    drawChart(holder, points, extra, labelOf);
  }

  function drawChart(holder, points, extra, labelOf) {
    const width = Math.max(280, holder.clientWidth || 600);
    const height = 180, padL = 48, padR = 8, padT = 8, padB = 20;
    const all = [...points, ...(extra || [])].filter((v) => v != null);
    const steps = [1, 2, 5, 10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 5000];
    const step = steps.find((c) => c * 4 >= Math.max(...all, 1) * 1.15) || 5000;
    const max = step * 4;
    const n = Math.max(2, points.length);
    const x = (i) => padL + (i / (n - 1)) * (width - padL - padR);
    const y = (v) => padT + (1 - v / max) * (height - padT - padB);
    const svg = s("svg", { viewBox: `0 0 ${width} ${height}`, role: "img", "aria-label": `${t("latencyTitle")}: ${componentName(state.latency)}`, tabindex: "0", "data-key": "chart" });
    const grid = s("g", { class: "grid" });
    for (let k = 0; k <= 4; k += 1) {
      const v = step * k;
      grid.append(s("line", { x1: padL, x2: width - padR, y1: y(v), y2: y(v) }), s("text", { x: padL - 6, y: y(v) + 4, "text-anchor": "end" }, `${fmtMs(v)} ms`));
    }
    svg.append(grid);
    const path = (values, cls) => {
      let d = "", pen = false;
      values.forEach((v, i) => { if (v == null) { pen = false; return; } d += `${pen ? "L" : "M"}${x(i).toFixed(1)},${y(v).toFixed(1)}`; pen = true; });
      values.forEach((v, i) => { if (v != null && (values[i - 1] == null) && (values[i + 1] == null)) svg.append(s("circle", { class: `${cls} point`, cx: x(i), cy: y(v), r: 2 })); });
      if (d) svg.append(s("path", { class: animate ? `${cls} draw` : cls, d, pathLength: animate ? "1" : null }));
    };
    // the first drawing of a series (new service or period) traces in; a poll redraws it still
    const chartKey = `${state.latency}|${state.period}`;
    const animate = state.chartKey !== chartKey && !REDUCED.matches;
    state.chartKey = chartKey;
    if (extra) path(extra, "line line--p95");
    path(points, "line");
    const cursor = s("line", { class: "cursor", y1: padT, y2: height - padB, visibility: "hidden" });
    const dot = s("circle", { class: "dot-marker", r: 4, visibility: "hidden" });
    svg.append(cursor, dot);
    holder.replaceChildren(svg);
    let current = -1;
    const show = (index) => {
      current = Math.max(0, Math.min(points.length - 1, index));
      const v = points[current];
      cursor.setAttribute("x1", x(current)); cursor.setAttribute("x2", x(current)); cursor.setAttribute("visibility", "visible");
      if (v != null) { dot.setAttribute("cx", x(current)); dot.setAttribute("cy", y(v)); dot.setAttribute("visibility", "visible"); } else dot.setAttribute("visibility", "hidden");
      const content = [h("div", { class: "tip__title num", text: labelOf(current) }), h("div", { text: v == null ? t("slot.nodata") : `${fmtMs(v)} ms` })];
      if (extra && extra[current] != null) content.push(h("div", { text: `p95: ${fmtMs(extra[current])} ms` }));
      showTip(v != null ? dot : cursor, content);
    };
    const hide = () => { cursor.setAttribute("visibility", "hidden"); dot.setAttribute("visibility", "hidden"); hideTip(); };
    const indexAt = (cx) => { const r = svg.getBoundingClientRect(); const px = ((cx - r.left) / r.width) * width; return Math.round(((px - padL) / (width - padL - padR)) * (n - 1)); };
    svg.addEventListener("pointermove", (e) => show(indexAt(e.clientX)));
    svg.addEventListener("pointerdown", (e) => show(indexAt(e.clientX)));
    svg.addEventListener("pointerleave", (e) => { if (e.pointerType === "mouse") hide(); });
    svg.addEventListener("focus", () => show(points.length - 1));
    svg.addEventListener("blur", hide);
    svg.addEventListener("keydown", (e) => {
      if (e.key === "ArrowLeft" || e.key === "ArrowRight") { e.preventDefault(); show((current < 0 ? points.length - 1 : current) + (e.key === "ArrowLeft" ? -1 : 1)); }
      else if (e.key === "Escape") hide();
    });
  }

  function renderHistory(data) {
    const list = historyIncidents(data);
    if (!list.length) { $("history").replaceChildren(h("p", { class: "quiet", text: t("noHistory") })); return; }
    const byDay = new Map();
    for (const i of list) { const k = dayOf(i.started); if (!byDay.has(k)) byDay.set(k, []); byDay.get(k).push(i); }
    $("history").replaceChildren(...[...byDay.entries()].map(([day, items]) => h("div", { class: "hday" },
      h("h3", { class: "hday__date", text: fmtIsoDay(day, true) }),
      items.map((i) => {
        const details = h("details", { class: "past", "data-impact": i.impact, "data-incident": i.id, id: `incident-${i.id}` },
          h("summary", { "data-key": `past-${i.id}` },
            icon("chev", "past__chev"),
            h("span", { class: "past__main" },
              h("strong", { text: L(i.title) }),
              h("span", { class: "muted num", text: `${fmtTime(i.started)}${i.ended ? `–${sameDay(i.started, i.ended) ? fmtTime(i.ended) : fmtDateTime(i.ended)} · ${fmtDuration(ms(i.ended) - ms(i.started))}` : ` · ${t("ongoing")}`} · ${names(i.components)}` })),
            h("span", { class: "tag", "data-impact": i.impact, text: i.kind === "maintenance" ? t("kind.maintenance") : t(`impactLabel.${i.impact}`) })),
          h("div", { class: "past__body" }, h("p", { class: "muted", text: t(`impact.${i.impact}`) }), timeline(i.updates),
            h("button", { type: "button", class: "button button--ghost", onclick: () => copy(`${location.origin}${location.pathname}#incident-${i.id}`) }, icon("link"), t("open.copy"))));
        details.open = state.openIncidents.has(i.id);
        details.addEventListener("toggle", () => { details.open ? state.openIncidents.add(i.id) : state.openIncidents.delete(i.id); });
        return details;
      }))));
  }

  // ---------- Ma'lumot ----------
  function renderInfo(data) {
    const infra = data.infrastructure || {};
    const vars = { ms: fmtMs(infra.slow_ms || 3000), down: infra.down_after || 2, slow: infra.degraded_after || 5, rec: infra.recover_after || 3, stale: data.stale_after_s };
    const sub = (name, title, ...body) => h("div", { class: "block" }, h("h3", { class: "block__title" }, icon(name, "icon--lead"), h("span", { text: title })), ...body);
    const fill = (text) => text.replace(/\{(\w+)\}/g, (_, k) => vars[k] ?? "");
    $("method").replaceChildren(
      h("p", { class: "lead", text: t("m.interval", { n: data.interval_s }) }),
      sub("eye", t("m.what"), h("div", { class: "table-wrap" }, h("table", { class: "table" },
        h("thead", {}, h("tr", {}, h("th", { scope: "col", text: t("table.service") }), h("th", { scope: "col", text: t("col.kind") }), h("th", { scope: "col", text: t("m.how") }))),
        h("tbody", {}, data.components.map((c) => h("tr", {}, h("th", { scope: "row", text: fullName(c) }),
          h("td", { text: t(`skind.${c.kind}`) }),
          h("td", { text: (c.checks.length ? c.checks.map((k) => k.kind) : [c.probe || "unknown"]).map((k) => t(`probe.${k}`) || k).join(" + ") }))))))),
      sub("pulse", t("m.states"), h("ul", { class: "bullets" }, t("m.stateRules").map((r) => h("li", { text: fill(r) })))),
      sub("layers", t("m.overall"), h("ul", { class: "bullets" }, t("m.overallRules").map((r) => h("li", { text: r })))),
      sub("gauge", t("m.uptime"), h("p", { text: t("m.uptimeText") })),
      sub("calendar", t("m.nodata"), h("p", { text: t("m.nodataText") })),
      sub("timer", t("m.latency"), h("dl", { class: "pairs" }, t("m.latencyKinds").map(([k, v]) => h("div", {}, h("dt", { text: k }), h("dd", { text: v }))))),
      sub("warn", t("m.limits"), h("ul", { class: "bullets" }, t("m.limitsList").map((r) => h("li", { text: r })))),
      h("p", { class: "muted", text: t("m.tz") }));

    const worst = { operational: 0, maintenance: 1, unknown: 2, degraded: 3, outage: 4 };
    const tone = { operational: "ok", maintenance: "ok", unknown: "unknown", degraded: "warn", outage: "bad" };
    const projects = data.groups.map((g) => ({ group: g, members: data.components.filter((c) => c.group === g.id && c.in_overall) }))
      .filter((p) => data.components.some((c) => c.group === p.group.id));
    $("projects-aside").textContent = t("projectsAside", { n: projects.length, c: data.components.length });
    $("projects").replaceChildren(...projects.map(({ group, members }) => {
      const status = members.reduce((acc, c) => (worst[c.status] > worst[acc] ? c.status : acc), "operational");
      const key = members.length ? tone[status] : "unknown";
      const count = data.components.filter((c) => c.group === group.id).length;
      return h("li", { class: "row" },
        tile(data.components.find((c) => c.group === group.id && c.icon)?.icon || "layers"),
        h("span", { class: "row__main" },
          h("strong", { text: L(group.name) }),
          h("span", { class: "muted", text: L(group.description) }),
          h("span", { class: "muted num", text: t("projectCount", { n: count }) })),
        h("span", { class: "project__end" },
          h("span", { class: "pill", "data-status": { ok: "operational", warn: "degraded", bad: "outage", unknown: "unknown" }[key] },
            icon({ ok: "ok", warn: "slow", bad: "down", unknown: "unknown" }[key]), t(`projectState.${key}`)),
          group.url ? h("a", { class: "icon-button", href: group.url, target: "_blank", rel: "noopener", "aria-label": `${t("projectOpen")}: ${L(group.name)}`, title: t("projectOpen") }, icon("external")) : null));
    }));

    $("planned-section").hidden = !data.planned.length;
    $("planned").replaceChildren(...data.planned.map((c) => h("li", { class: "row" },
      tile("calendar"),
      h("span", { class: "row__main" },
        h("strong", { text: `${L(data.groups.find((g) => g.id === c.group)?.name) || c.group} — ${L(c.name)}` }),
        h("span", { class: "muted", text: L(c.description) })),
      h("span", { class: "tag", text: t(`skind.${c.kind}`) }))));

    const fact = (name, label, value) => h("div", { class: "fact" }, h("dt", {}, tile(name), h("span", { text: label })), h("dd", { class: "num", text: value || t("fact.unknown") }));
    const tlsLeft = infra.tls_valid_until ? Math.floor((ms(infra.tls_valid_until) - now()) / 86_400_000) : null;
    $("facts").replaceChildren(
      fact("flag", t("fact.since"), data.monitoring_since && fmtDateTime(data.monitoring_since, true)),
      fact("refresh", t("fact.interval"), t("fact.every", { n: data.interval_s })),
      fact("layers", t("fact.projects"), String(data.groups.filter((g) => data.components.some((c) => c.group === g.id)).length)),
      fact("list", t("fact.components"), String(data.components.length)),
      fact("power", t("fact.restart"), data.running_since && fmtDateTime(data.running_since, true)),
      fact("lock", t("fact.tls"), infra.tls_valid_until && t("fact.until", { d: fmtIsoDay(dayOf(infra.tls_valid_until), true), n: tlsLeft })));

    const base = location.protocol === "https:" ? location.origin : (data.site && data.site.url) || "https://status.nyrosoft.uz";
    $("open-data").replaceChildren(...[["status.json", "json", "braces"], ["feed.xml", "feed", "feed"], ["badge.svg", "badge", "badge"]].map(([file, key, name]) => h("div", { class: "row" },
      tile(name),
      h("span", { class: "row__main" }, h("a", { href: file, text: file }), h("span", { class: "muted", text: t(`open.${key}`) })),
      h("button", { type: "button", class: "icon-button", "aria-label": `${t("open.copy")}: ${file}`, title: t("open.copy"), onclick: () => copy(`${base}/${file}`) }, icon("copy")))));

    $("faq").replaceChildren(...t("faqItems").map(([q, a], i) => {
      const d = h("details", { class: "qa" }, h("summary", { "data-key": `faq-${i}` }, icon("chev", "past__chev"), h("span", { text: q })), h("p", { text: a }));
      d.open = state.openIncidents.has(`faq-${i}`);
      d.addEventListener("toggle", () => { d.open ? state.openIncidents.add(`faq-${i}`) : state.openIncidents.delete(`faq-${i}`); });
      return d;
    }));
  }

  // ---------- clipboard ----------
  let toastTimer = null;
  async function copy(text) {
    let ok = false;
    try { await navigator.clipboard.writeText(text); ok = true; } catch { ok = false; }
    const box = $("toast");
    box.textContent = ok ? t("copied") : `${t("copyFailed")}: ${text}`;
    box.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { box.hidden = true; }, 2200);
  }

  // ---------- loading: one request at a time, timeout, backoff ----------
  let pollTimer = null;
  let inFlight = null;
  async function fetchJson(url) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), FETCH_TIMEOUT_MS);
    try {
      const response = await fetch(`${url}?t=${Date.now()}`, { cache: "no-store", headers: { Accept: "application/json" }, signal: controller.signal });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return await response.json();
    } finally { clearTimeout(timer); }
  }
  function load(manual = false) {
    if (inFlight) return inFlight;
    clearTimeout(pollTimer);
    inFlight = (async () => {
      try {
        state.data = M.normalize(await fetchJson(STATUS_URL));
        state.error = false; state.fetchFailed = false; state.failures = 0; state.okAt = Date.now();
      } catch {
        state.failures += 1;
        state.fetchFailed = Boolean(state.data);
        state.error = !state.data;
      } finally {
        state.loadedAt = Date.now();
        inFlight = null;
        render();
        schedule();
      }
    })();
    if (manual) $("announce").textContent = "";
    return inFlight;
  }
  function schedule() {
    clearTimeout(pollTimer);
    pollTimer = setTimeout(() => { if (document.hidden) schedule(); else load(); }, M.nextDelay(state.failures));
  }
  document.addEventListener("visibilitychange", () => { document.body.dataset.hidden = String(document.hidden); });
  document.addEventListener("visibilitychange", () => { if (!document.hidden && Date.now() - state.loadedAt > 60_000) load(); });
  // the "N seconds ago" texts age without a new request
  setInterval(() => { if (!document.hidden) renderBanner(); }, 15_000);

  // ---------- controls ----------
  document.querySelectorAll("[data-lang]").forEach((button) => button.addEventListener("click", () => {
    state.lang = button.dataset.lang;
    store.set("status-lang", state.lang);
    render();
  }));
  const root = document.documentElement;
  $("theme-toggle").replaceChildren(icon("sun", "icon--sun"), icon("moon", "icon--moon"));
  const savedTheme = store.get("status-theme");
  if (savedTheme === "light" || savedTheme === "dark") root.dataset.theme = savedTheme;
  $("theme-toggle").addEventListener("click", () => {
    const systemDark = window.matchMedia("(prefers-color-scheme: dark)").matches;
    const current = root.dataset.theme || (systemDark ? "dark" : "light");
    const next = current === "light" ? "dark" : "light";
    if ((next === "dark") === systemDark) { delete root.dataset.theme; store.set("status-theme", null); }
    else { root.dataset.theme = next; store.set("status-theme", next); }
  });
  let resizeTimer = null;
  window.addEventListener("resize", () => { clearTimeout(resizeTimer); resizeTimer = setTimeout(() => state.data && renderLatency(state.data), 150); });

  route();
  render();
  load();
})();
