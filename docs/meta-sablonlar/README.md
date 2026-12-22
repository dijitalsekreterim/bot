# Meta mesaj şablonları (taslak)

Bu klasördeki dosyalar Meta'ya gönderilecek şablonların taslağıdır. Kod bir şablonu ancak ilgili ortam değişkeni girildiğinde kullanır; değişken boşken davranış bugünküyle aynıdır.

## randevu_hatirlatma_v2 (Geliyorum / Ertele / İptal düğmeli hatırlatma)

- Kategori: **Utility** (hizmet). Metinde kampanya, indirim ya da tanıtım olmamalı; yoksa Meta pazarlama sayabilir.
- Dil: Türkçe (`tr`).
- Değişkenler: `{{1}}` işletme adı, `{{2}}` gün ve saat (ör. "yarın 14:00"), `{{3}}` hizmet (personel varsa "Saç kesimi · Ahmet").
- Düğmeler sırası önemli: 1. Geliyorum, 2. Ertele, 3. İptal. Kod düğmelere bu sırayla `rm:ok:<randevu>`, `rm:er:<randevu>`, `rm:ip:<randevu>` dönüş değerlerini koyar.

### Kurucunun yapacakları

1. Meta Business Suite → WhatsApp Yöneticisi → **Mesaj şablonları** → **Şablon oluştur**.
2. Kategori "Hizmet (Utility)", ad `randevu_hatirlatma_v2`, dil Türkçe.
3. Gövde metnini ve alt bilgiyi `randevu_hatirlatma_v2.json` dosyasındaki gibi yaz; örnek değerleri gir.
4. "Düğmeler" bölümünde **Hızlı yanıt** türünde üç düğme ekle: Geliyorum, Ertele, İptal (bu sırayla).
5. Onay gelince Coolify'da bot uygulamasına `REMINDER_TEMPLATE_V2=randevu_hatirlatma_v2` ekle ve yeniden yayınla.

Not: Bu şablon her işletmenin kendi WhatsApp hesabında (WABA) onaylı olmalıdır. Şablonu biz göndermedik; Meta'ya gönderim ve onay sizde.

## tekrar_gelme (tekrar gelme hatırlatması)

- Kategori büyük olasılıkla **Marketing** (pazarlama) olur: Meta "zamanınız geldi" mesajını hizmet değil tanıtım sayabilir. Pazarlama mesajı için müşterinin onayı ve İYS kaydı gerekir; ret (DUR) seçeneği metinde olmalı. Hukuki görüş almadan açmayın.
- Değişkenler: `{{1}}` işletme adı, `{{2}}` hizmet adı.
- Onaylanırsa Coolify'da `REBOOK_TEMPLATE=tekrar_gelme`. Girilmezse hiçbir mesaj gitmez; liste panelde "Bekleyenler" sayfasında wa.me bağlantısıyla kalır.

## seans_hatirlatma (güzellik merkezi: seansı gelen paket)

- Müşterinin satın aldığı seans paketinin sıradaki seansını hatırlatır; daha önce alınmış bir hizmetin devamı olduğu için büyük olasılıkla **Utility** (hizmet) kategorisine girer. Meta yine de pazarlama sayabilir; onay ekranındaki kategoriyi kontrol edin.
- Değişkenler: `{{1}}` işletme adı, `{{2}}` hizmet adı, `{{3}}` kalan seans sayısı.
- Onaylanırsa Coolify'da `PACKAGE_TEMPLATE=seans_hatirlatma`. Girilmezse yalnızca son 24 saatte yazmış müşteriye serbest mesaj gider; diğerleri panelde "Paketler → Seansı yaklaşanlar" listesinde wa.me bağlantısıyla kalır. Her seans için en fazla bir kez gönderilir.

