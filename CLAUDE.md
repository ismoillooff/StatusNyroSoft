# StatusNyroSoft — status.nyrosoft.uz

Server qoidalari (portlar, `/var/www` build, monitoringga qo'shish): `/root/.claude/CLAUDE.md`. Batafsil: `README.md`.

- `projects.json` — yagona registr. Qo'lda tahrirlamang: `nyrosoft-status registry apply|add-service|retire`
  (validatsiya + atomik yozish + `.registry-history/`). Har o'zgarishdan keyin `nyrosoft-status registry validate`.
- Serverga yangi loyiha/bot/worker/timer qo'shilsa yoki olib tashlansa — shu registr yangilanadi va
  `nyrosoft-status deploy-check <loyiha>` o'tishi kerak. `nyrosoft-status discover` bo'sh bo'lishi kerak.
- Ommaviy `status.json` ga port, unit nomi, fayl yo'li, token, xato matni chiqmaydi: tekshiruv tafsiloti
  (`checks[]`) faqat registrda, sahifaga faqat umumiy `kind` va natija boradi. `test_nothing_internal_leaks` buni tekshiradi.
- Natija yo'q = noma'lum, hech qachon «ishlamoqda» emas. Kuzatilmagan vaqt uchun foiz yozilmaydi.
- Frontend: build yo'q, CSP `script-src 'self'` — inline kod/stil yo'q (stil faqat CSSOM orqali), status.json'dan
  kelgan matn faqat `textContent`. Yangi xizmat turi uchun frontend kodi o'zgarmasligi kerak (matnlar `I18N` da).
- Animatsiya: faqat transform/opacity, birinchi chizishda; polling faqat o'zgargan qator/segmentni yangilaydi;
  `prefers-reduced-motion` hurmat qilinadi.
- O'zgarishdan keyin: unit testlar, `node --test web/tests/model.test.js`, kerak bo'lsa `selftest.py` va
  `holat-check.js`, keyin `bash deploy/deploy.sh`.
- Kod shu papkada; web build `/var/www/nyrosoft/status/releases/<id>` (`current` symlink); ma'lumot `/var/lib/nyrosoft-status`.
