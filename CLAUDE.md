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

## 3. Kodlama ilkeleri

Kaynak: [forrestchang/andrej-karpathy-skills](https://github.com/forrestchang/andrej-karpathy-skills) (MIT lisanslı). Andrej Karpathy'nin yapay zekanın kod yazarken yaptığı hatalara dair gözlemlerinden çıkarılmış dört ilke; burada kendi cümlelerimizle ve bu projeye göre yazıldı.

### 3.1 Kodlamadan önce düşün
- Varsayımlarını açıkça yaz. Bir isteğin birden fazla anlamı varsa sessizce birini seçme.
- Daha basit bir yol varsa söyle.
- Gece gözetimsiz çalışıyorsan soru soracak kimse yok: en makul yorumu seç, varsayımlarını ve açık soruları PR açıklamasına "Kurucunun kontrol etmesi gerekenler" başlığıyla yaz.

### 3.2 Önce sadelik
- Sadece istenen işi yapan en az kod. İstenmemiş özellik, "ileride lazım olur" ayarı ya da tek kullanımlık soyutlama ekleme.
- 200 satır yazdıysan ve 50 satırda olabiliyorsa yeniden yaz.

### 3.3 Cerrahi değişiklik
- Sadece işin gerektirdiği satırlara dokun. Yan taraftaki kodu, yorumları, biçimlendirmeyi "iyileştirme"; bozuk olmayanı yeniden düzenleme.
- Mevcut kod stiline uy.
- Senin değişikliğinin kullanılmaz bıraktığı import/değişken/fonksiyonları kaldır; önceden var olan ölü kodu silme, PR açıklamasında belirt.
- Her değişen satır doğrudan istenen işe bağlanabilmeli.

### 3.4 Hedef odaklı çalış
- İşi doğrulanabilir hedefe çevir: "doğrulama ekle" → önce hatalı girdiler için test yaz, sonra geçir; "hatayı düzelt" → önce hatayı yeniden üreten test yaz, sonra geçir.
- Çok adımlı işlerde kısa plan yaz: her adımın yanında nasıl doğrulanacağı.
- Bitirmeden önce `npm test` çalıştır; testler geçmeden işi bitmiş sayma.

## 4. Az kod (YAGNI)

Yeni kod yazmadan önce sırayla sor:

1. Buna gerçekten gerek var mı? Varsayımsal bir ihtiyaçsa yazma, PR'da tek satırla belirt.
2. Bu repoda zaten var mı? Varsa onu kullan.
3. Node.js standart kütüphanesi ya da platform bunu yapıyor mu? Yapıyorsa onu kullan; yeni npm paketi ekleme.
4. Ancak bunlardan sonra yeni kod yaz.

Bu kural güvenlik, KVKK, hata yakalama ve test için **asla** gerekçe olamaz: bunlar her zaman yapılır.
