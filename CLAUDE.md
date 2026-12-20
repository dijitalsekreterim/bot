# CLAUDE.md — Dijital Sekreterim bot

Bu dosya, bu repoda çalışan yapay zeka kodlama ajanları (Claude Code ve gece çalışan Bot geliştirici ajanı) için kurallardır. Her işe başlamadan önce oku.

## 1. Proje

- Türkiye'deki randevuyla çalışan işletmeler (berber, kuaför, diş kliniği, halı saha, veteriner, sürücü kursu vb.) için çok kiracılı WhatsApp randevu botu ve işletme paneli.
- Node.js (>= 22.13), harici npm paketi yok. Testler: `npm test` (`node --test`).
- Yayın: Coolify, `api.dijitalsekreterim.com.tr`. Gizli bilgiler sadece ortam değişkenlerinde durur (README'ye bak).
- Kullanıcıya görünen metinler, PR açıklamaları ve commit mesajları Türkçe.

## 2. Değişmez kurallar

1. **Repo herkese açık.** `.env`, token, anahtar, şifre, gerçek telefon numarası, müşteri ya da hasta verisi asla commit edilmez. Testlerde sahte numara ve sahte veri kullan. Commit öncesi diff'i bu açıdan kontrol et.
2. **KVKK.** Telefon, isim, randevu notu ve sağlık bilgisi loglara ve hata mesajlarına düz metin yazılmaz (gerekirse maskele: `9055******99`). Sağlık verisi (klinikler) ayrı tutulur, erişimi sınırlıdır, saklama ve silme süresi tanımlıdır.
3. **WhatsApp.** Sadece resmi Meta WhatsApp Cloud API. Meta onaylı şablon mesajlara pazarlama içeriği eklenmez. Müşteri son 24 saatte yazmadıysa düz mesaj gönderilmez; şablon kullanılır ya da atlanır.
4. **Mevcut güvenliği bozma.** Paneldeki CSRF, oturum, giriş deneme sınırı, çıktı kaçışlama ve işletme bazlı sorgu sınırları korunur; her yeni sorgu giriş yapan işletmeyle sınırlanır.
5. **Yayın ve birleştirme insanda.** main'e doğrudan push yok, PR birleştirme yok, sunucuya/Coolify'a deploy yok. Ayrı dalda çalış, taslak PR aç.

## 3. Skill'ler (`.claude/skills/`)

Bu repoda şu skill'ler kurulu. Her oturumda kullan:

| Ne zaman | Skill |
|---|---|
| Oturum başından sonuna, her zaman açık | `caveman` (normal seviye), `ponytail` (full seviye) |
| Kod yazarken, incelerken, düzenlerken | `karpathy-guidelines` |
| Her yeni özellik ve hata düzeltmesinde, kod yazmadan önce | `test-driven-development` |
| Hata, kırık test ya da beklenmeyen davranışta, düzeltme önermeden önce | `systematic-debugging` |
| "Bitti / geçti / düzeldi" demeden, commit ve PR'dan önce | `verification-before-completion` |

Kaynaklar ve lisanslar: `.claude/skills/README.md`.

### Bu projeye özel ayarlar (skill'lerle çelişirse bunlar geçerli)

1. **Dil Türkçe.** `caveman` yazım tarzını kısaltır, dili değiştirmez. Commit mesajları, PR açıklamaları, koddaki yorumlar, README ve Google Sheets'e yazılanlar normal, tam cümleli Türkçe olur (caveman'in kendi kuralı da bunu ister). Caveman sadece ajanın sohbet içi kısa durum mesajları içindir.
2. **Gece soru soracak kimse yok.** Skill'ler "insana sor" diyorsa ve gözetimsiz çalışıyorsan: en makul yorumu seç, varsayımlarını ve açık soruları PR açıklamasına "Kurucunun kontrol etmesi gerekenler" başlığıyla yaz. `systematic-debugging` 3 başarısız düzeltmeden sonra mimariyi sorgulamayı söylüyorsa dur, bulduklarını PR'a ya da Geliştirme Günlüğü'ne yaz, 4. denemeyi yapma.
3. **Plan.** Çok adımlı işlerde koda başlamadan kısa bir plan yaz (her adımın yanında nasıl doğrulanacağı) ve PR açıklamasına koy. Onay bekleme; planı uygulayıp taslak PR aç.
4. **Az kod, eksik güvenlik değil.** `ponytail` ve `karpathy-guidelines` gereksiz kodu keser; güvenlik, KVKK, girdi doğrulama, hata yakalama ve test bu yüzden **asla** atlanmaz. Yeni npm paketi ekleme; Node.js standart kütüphanesini kullan.
5. **Test komutu:** `npm test`. Testler geçmeden işi bitmiş sayma.
