# Dijital Sekreterim bot

WhatsApp Cloud API üzerinden çalışan randevu botu. Müşteri yazar; bot hizmet, gün ve boş saat sorar, onaylanınca randevuyu kaydeder. Çakışan randevuya izin vermez, müşteri kendi randevularını görüp iptal edebilir (başlama saati geçmiş randevu, bottan da panelden de iptal edilemez).

## Düğme ve liste mesajları

Bot seçenekleri WhatsApp etkileşimli mesajlarıyla gönderir; müşteri dokunarak seçer. Yazarak cevap vermek de aynen çalışır: numara ("2"), serbest metin ("yarın 15:00", "Ahmet usta").

- Ana menü: düğmeler "Randevu al", "Randevularım", "İptal".
- Hizmet: liste (satırda süre ve fiyat). 10'dan fazla hizmette 9 hizmet + "Diğer hizmetler".
- Personel (seçtirme açık ve en az 2 kişi): 2 kişide düğmeler [Ad1, Ad2, Farketmez], 3 ve üzerinde liste (son satır "Farketmez").
- Gün: liste ("Yarın · 21 Ara Pzt", "8 boş saat"), en fazla 10 satır; fazlası "Sonraki günler".
- Saat: o gün 10 veya daha az boş saat varsa doğrudan liste; fazlaysa önce "Sabah / Öğle / Akşam" düğmeleri (12:00 öncesi, 12:00–17:00, 17:00 sonrası; sadece boş saati olanlar). Dilimde 10'dan fazla saat varsa 9 saat + "Daha sonraki saatler".
- Onay: "✅ Onayla", "Başka saat", "Vazgeç". Randevularım: liste → "İptal et" / "Geri" → "Evet, iptal et" / "Hayır".
- Bilinmeyen mesaj ve SSS cevabından sonra (menüdeyken) "Randevu al" / "Menü".

Seçim id ile eşleştirilir, düğme yazısına güvenilmez. Gösterilen seçeneklerin id'leri sırasıyla oturuma yazılır; "2" yazmak ikinci seçeneğe dokunmakla aynıdır. Eski bir mesajdaki seçenek (ör. değişmiş bir özetin "Onayla" düğmesi) kabul edilmez. Etkileşimli mesaj gönderilemezse aynı içerik numaralı düz metin olarak gider. Yardımcılar: `src/interactive.js` (`buttonsReply`, `listReply`).

## Ortam değişkenleri (Coolify → Environment Variables)

Gizli bilgiler koda yazılmaz:

- `VERIFY_TOKEN`: Meta webhook doğrulama kelimesi
- `WHATSAPP_TOKEN`: Meta erişim token'ı
- `APP_SECRET`: Meta uygulama gizli anahtarı (imza kontrolü için, mutlaka girin)
- `DEMO_PHONE_NUMBER_ID`: Test numarasının "Phone number ID"si. Girilirse bu numaraya "Demo Kuaför" adlı örnek işletme ve 3 hizmet otomatik eklenir.
- `DEMO_BUSINESS_NAME` (isteğe bağlı): Örnek işletmenin adı
- `REMINDER_TEMPLATE` (isteğe bağlı): Meta'da onaylanmış hatırlatma şablonunun adı (Türkçe, gövdede 3 değişken: {{1}} işletme, {{2}} gün ve saat, {{3}} hizmet). Girilmezse müşteri son 24 saatte yazmadıysa hatırlatma atlanır.
- `REBOOK_TEMPLATE` (isteğe bağlı): Tekrar gelme hatırlatması şablonunun adı (pazarlama kategorisi; İYS ve onay gerekir). Girilmezse gönderilmez.
- `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI`, `TOKEN_ENC_KEY` (isteğe bağlı, dördü birlikte): Google Takvim bağlantısı. Biri eksikse özellik panelde hiç görünmez. Ayrıntı: "Google Takvim bağlantısı" bölümü.
- `AI_ENABLED`, `ANTHROPIC_API_KEY`, `AI_MODEL` (varsayılan `claude-haiku-5-5`), `AI_DAILY_LIMIT` (varsayılan 200; işletme başına günlük): Yapay zekâ ile akıcı cevap (deneme). Varsayılan kapalı. Ayrıntı: "Yapay zekâ ile akıcı cevap" bölümü.
- `PACKAGE_TEMPLATE` (isteğe bağlı): Güzellik merkezinde seansı gelen paket hatırlatması şablonunun adı (`docs/meta-sablonlar/seans_hatirlatma.json`). Girilmezse yalnızca 24 saat penceresindeki müşteriye serbest mesaj gider.
- `REMINDER_TEMPLATE_V2` (isteğe bağlı): Geliyorum / Ertele / İptal hızlı yanıt düğmeli hatırlatma şablonunun adı (taslak: `docs/meta-sablonlar/randevu_hatirlatma_v2.json`). Girilirse pencere dışında `REMINDER_TEMPLATE` yerine bu kullanılır.
- `PAYTR_MERCHANT_ID`, `PAYTR_MERCHANT_KEY`, `PAYTR_MERCHANT_SALT` (isteğe bağlı, üçü birlikte): Panelden PayTR ile abonelik ödemesi. Biri eksikse ödeme panelde hiç görünmez ("Ödeme sistemi yakında" metni kalır). PayTR Mağaza Paneli → **Destek & Kurulum** → **Bilgi** sayfasında: **Mağaza No** = `PAYTR_MERCHANT_ID`, **Mağaza Parola** = `PAYTR_MERCHANT_KEY`, **Mağaza Gizli Anahtar** = `PAYTR_MERCHANT_SALT` (bu sayfayı yalnızca ana kullanıcı ve teknik kullanıcı görür). Ayrıntı: "Abonelik ödemesi (PayTR)" bölümü.
- `PAYTR_TEST_MODE` (varsayılan `1`): `1` iken PayTR'ye test işlemi gönderilir, gerçek ücret alınmaz. Canlıya geçerken `0` yapın.
- `PAYTR_DEBUG` (varsayılan `0`): `1` iken PayTR token isteği hata verirse PayTR'nin hata metni ödeme sayfasında gösterilir (yalnızca kurulum sırasında açın).
- `GRACE_DAYS` (varsayılan `3`): Ödenen dönem bittikten sonra panel ve botun kaç gün daha açık kalacağı (yalnızca online ya da havale ödemesi yapmış işletmelerde).
- `PANEL_BASE_URL`: PayTR'nin ödeme sonrası yönlendirdiği adreslerde de kullanılır (`/panel/odeme/sonuc`, `/panel/odeme/hata`).

## Hatırlatmalar

Bot her dakika randevuları kontrol eder; randevudan 24 saat ve 2 saat önce müşteriye hatırlatma gönderir. WhatsApp kuralı gereği müşteri son 24 saatte yazdıysa düz mesaj, yazmadıysa onaylı şablon kullanılır. Son anda alınan randevulara gereksiz hatırlatma gitmez, iptal edilenlere hiç gitmez. Askıdaki ya da denemesi biten işletmenin hatırlatmaları gönderilmez, "beklemede" (`paused`) kalır; işletme yeniden açılınca randevusu hâlâ gelecekte olanlar normal zamanında gönderilir, geçmiş olanlar atlanır (`skipped`).

- `OWNER_NOTIFY_TEMPLATE` (isteğe bağlı): İşletme sahibi bildirimleri için Meta'da onaylanmış şablonun adı (ör. `isletme_bildirimi`, Türkçe, 4 değişken: {{1}} müşteri, {{2}} tarih-saat, {{3}} hizmet, {{4}} "oluşturuldu"/"iptal edildi"; günlük özet şablonla gönderilmez). Girilmezse sahip son 24 saatte işletme numarasına yazmadıysa bildirim atlanır.
- `BACKUP_DIR` (isteğe bağlı): Gece yedeklerinin klasörü. Varsayılan veritabanının yanındaki `backups` (`/app/data/backups`).

### Düğmeli hatırlatma, Ertele ve gelmeme

- Müşteri son 24 saatte yazdıysa hatırlatma **✅ Geliyorum / 🔁 Ertele / ❌ İptal** düğmeleriyle gider. Pencere dışındaysa `REMINDER_TEMPLATE_V2` girilmişse aynı düğmeli onaylı şablon, yoksa eskisi gibi `REMINDER_TEMPLATE` kullanılır. Şablon taslağı: `docs/meta-sablonlar/`.
- **Geliyorum:** panelde randevunun yanında "✓ Geliyorum dedi" görünür. **İptal:** bot önce onay sorar, sonra saat boşalır. **Ertele:** aynı hizmet (ve aynı personel) için eski saate en yakın 3 boş saat; seçilince önce yeni randevu alınır, sonra eskisi iptal edilir.
- Panelde başlamış randevularda tek dokunuşla **Geldi / Gelmedi**. 2 kez "Gelmedi" işaretlenen müşteriye bot, sohbetten aldığı bir sonraki randevuyu kaydetmeden önce nazik bir ek onay sorar.
- Sütunlar (eklemeli): `appointments.customer_confirmed_ms`, `appointments.attendance`. Kod: `src/katilim.js`.

## Sahip bildirimleri

Panel → **Bildirimler** sayfasından işletme sahibi kendi numarasını girer. Müşteri bottan randevu aldığında ya da iptal ettiğinde işletme numarasından sahibe WhatsApp mesajı gider (ör. `📅 Yeni randevu: Ali · Saç kesimi · Yarın 14:00`). Panelden sahibin kendi yaptığı iptaller bildirilmez; elle eklenen randevular isteğe bağlıdır. İsteğe bağlı günlük özet her sabah 08:00'de günün randevularını gönderir (sunucu kapalıysa 11:59'a kadar telafi edilir, günde bir kez). Gönderim arka planda yapılır, bot cevabını bekletmez. Meta kuralı: sahip son 24 saatte işletme numarasına yazmadıysa düz mesaj gitmez; `OWNER_NOTIFY_TEMPLATE` varsa şablon kullanılır, yoksa atlanır ve kayda yazılır. Sayfada "Test bildirimi gönder" düğmesi vardır.

## Gece yedeği

Yönetimde işletme silmeden önce alınan `silme-oncesi-*.db` kopyaları 30 gün saklanır; daha eskileri gece yedeği sırasında silinir (kayda yalnızca sayı yazılır).

Her gece 03:30'da (İstanbul) veritabanının tutarlı kopyası `VACUUM INTO` ile `/app/data/backups/bot-YYYY-MM-DD.db` dosyasına alınır; en yeni 14 yedek saklanır. Açılışta bugünün yedeği yoksa hemen bir yedek alınır. Yedekler aynı kalıcı depolamada durur; sunucu diski kaybına karşı ara sıra bilgisayarınıza indirin.

## Panel (işletme sahibi)

İşletme sahibi telefonundan `https://api.dijitalsekreterim.com.tr/panel` adresine girerek randevularını ve ayarlarını yönetir. Bot ile aynı uygulama ve aynı veritabanı kullanılır; ek paket gerekmez.

**İlk kurulum:** Panelde hiç kullanıcı yoksa uygulama açılırken kayıtlara (Coolify → Logs) "Panel kurulum bağlantısı oluşturuldu" yazar. Bağlantının kendisi güvenlik için kayda yazılmaz; veritabanı klasöründeki 600 izinli dosyaya konur. Coolify → bot uygulaması → Terminal'de okuyun:

```
cat /app/data/panel-kurulum-baglantisi.txt
```

Bu bağlantıyı açıp e-posta, şifre (en az 10 karakter) ve yönetilecek işletmeyi seçin. Bağlantı tek kullanımlıktır ve 24 saat geçerlidir; kullanılınca silinir. Süresi dolarsa uygulamayı yeniden başlatın, hâlâ kullanıcı yoksa yeni bağlantı yazılır. Kullanıcı oluştuktan sonra bağlantı üretilmez. Veritabanında bağlantının ve oturumların sadece özetleri (sha256) saklanır.

**Ortam değişkeni:**

- `PANEL_BASE_URL` (isteğe bağlı): Kurulum bağlantısında kullanılan adres. Varsayılan `https://api.dijitalsekreterim.com.tr`. `http://` ile başlarsa (yerel deneme) çerezlere `Secure` bayrağı konmaz.
- `PANEL_PROXY_HOPS` (isteğe bağlı, varsayılan 1): Giriş deneme sınırı için istemci IP'si X-Forwarded-For'un sondan bu kadarıncı adresinden alınır. Sadece Traefik varsa 1; önünde ayrıca bir CDN/vekil varsa 2.

**Özellikler:**

- Giriş / çıkış, şifre değiştirme (diğer cihazlardaki oturumlar kapanır)
- Randevular: bugün ve yaklaşan randevular gün gün; Bugün / Bu hafta / Tümü (30 gün) / Geçmiş (30 gün) filtreleri; bugünkü ve bu haftaki randevu sayısı. Müşterinin telefonu biliniyorsa gösterilir, yoksa "WhatsApp kullanıcısı" yazar.
- Randevu iptali (onay adımıyla); isteğe bağlı olarak müşteriye WhatsApp ile bildirim. Bildirim gönderilemezse iptal yine yapılır ve uyarı gösterilir.
- Elle randevu ekleme (telefonla / yüz yüze): botla aynı çakışma kontrolü, çalışma saati kontrolü (istenirse dışına da eklenebilir). Telefonu girilmeyen randevulara hatırlatma gönderilmez.
- Hizmetler: ekleme, düzenleme, aktif/pasif yapma (silme yok; eski randevular korunur)
- Çalışma saatleri: her gün için kapalı ya da bir/iki zaman aralığı
- Ayarlar: işletme adı, saat aralığı, aynı anda kaç müşteri, randevular arası hazırlık süresi, en erken randevu süresi, kaç gün ileri, müşteri başına aktif randevu

**Kurulum sihirbazı (`/panel/kurulum`):** Kendi kaydolan işletme sahibi kayıttan sonra ve kurulum bitene kadar her girişte sihirbaza gelir; ilerleme %20'den başlar ("Hesabınız açıldı" baştan tamam). Dört adım: adres, çalışma saatleri (sektör şablonundan dolu, "Hafta içi hepsine uygula"), hizmetler ve fiyatlar (şablondan dolu satırlar, ekle/kaldır), botu deneme (numara bağlıysa wa.me düğmesi ve QR kod, bağlı değilse destek hattına WhatsApp'tan yazma düğmesi). Bitiş ekranında özet ve isteğe bağlı "Sonraki adımlar" listesi (personel, bildirimler, Google yorum ve harita) veri girildikçe kendiliğinden işaretlenir. Adımların tamamlanması gerçek veriden çıkarılır; şablondan gelen saat ve hizmetler için yalnızca "gözden geçirildi" anı saklanır. Sihirbazdan çıkılırsa diğer sayfalarda "Kurulum %60 tamamlandı · Devam et →" şeridi görünür (tarayıcı oturumu boyunca kapatılabilir). Sihirbazdan önce açılmış işletmeler yönlendirilmez; adres, saat ve en az bir hizmeti varsa tamam sayılır. Yönetici, işletme düzenleme sayfasındaki "Kurulum sihirbazı" bölümünden botun WhatsApp numarasını girer (wa.me düğmesi bu numaraya açılır) ve isterse kurulumu tamamlandı sayar. Askıdaki ya da denemesi biten işletmede sihirbaz salt okunurdur. Sayfalarda JavaScript yoktur; geçişler CSS görünüm geçişleriyle (View Transitions) yapılır ve "hareketi azalt" ayarında animasyonlar kapanır. `?t=` bağlantısıyla gelen ilk yönetici kurulumu aynı adreste eskisi gibi çalışır.

**Güvenlik:** scrypt ile şifre özeti, 30 gün kayan oturum (HttpOnly, Secure, SameSite=Lax çerez), her formda CSRF anahtarı, e-posta ve IP başına 15 dakikada en fazla 5 hatalı giriş, tüm sorgular giriş yapan işletmeyle sınırlı, tüm çıktılar kaçışlanır, güvenlik başlıkları (CSP vb.), istek gövdesi en fazla 64 KB.

## Tek cümleyle randevu ve "Şimdi geldi" (panel)

- Randevular sayfasının üstündeki kutuya işletme sahibi "Ali yarın 15:00 saç kesimi Ahmet" gibi tek cümle yazar ya da klavyenin mikrofonuyla söyler. Bot önce bir onay kartı gösterir (ad · gün saat · hizmet · personel); kayıt yalnızca **Kaydet** ile yapılır. Saat doluysa ya da çalışma saati dışındaysa en yakın 3 boş saat düğme olarak gelir.
- Anlaşılan diğer cümleler: "şimdi geldi sakal" (şu andan başlayan randevu), "cuma 14:00'ü iptal et" (iptal ekranını açar), "yarın kim var", "bugün boşluk var mı". Anlaşılmazsa örnek kutucuklar çıkar.
- **＋ Şimdi geldi** düğmesi: hizmete dokun, randevu şu andan başlayarak yazılır (2 dokunuş).
- Kayıt botla aynı `booking.tryBook` işleminden geçer (çalışma saatleri, personel saatleri ve izinleri, kapasite, bekleme ve hazırlık süresi). Sahip için en erken randevu süresi ve randevu penceresi uygulanmaz; geçmiş saat ve bir yıldan uzak tarih kabul edilmez.
- Telefon yazılırsa "Müşteriye WhatsApp bildirimi için bilgi verildi" kutusu zorunludur. Müşteriye otomatik WhatsApp gönderilmez; kayıttan sonra sahibin kendi telefonundan açacağı hazır metinli bir wa.me bağlantısı sunulur.
- Randevunun kaynağı `appointments.source` sütununda tutulur: boş = bot ya da eski kayıt, `panel`, `simdi`. Sütun eklemelidir, eski kayıtlar değişmez.
- Kod: `src/hizli.js` (ayrıştırıcı, saf fonksiyon), `src/panel/hizli-page.js` (sayfalar). Testler: `test/hizli.test.js`, `test/hizli-panel.test.js`.

## Akıllı cevaplar (işletmenin kendi bilgilerinden)

- Bot müşterinin "Cumartesi açık mısınız?", "Boya ne kadar sürer / kaç para?", "Otopark var mı?", "Kartla ödeme olur mu?", "Hangi ustalar var?" gibi sorularını **yalnızca** panelde girilen bilgilerle cevaplar. Yapay zekâ ya da dış servis yok; kural tabanlıdır (Türkçe harf katlama, küçük yazım hatası toleransı, eş anlamlılar).
- Panel → İşletme bilgileri → "Sık sorulan bilgiler": adres tarifi / yakın yer, otopark, ödeme yöntemleri (nakit / kart / IBAN), engelli erişimi, çocuk kabulü, randevusuz kabul, iptal kuralı, kampanyalar ve en fazla 10 ek soru–cevap. Saklama: `businesses.sss_json` (eklemeli sütun).
- İki konu birden sorulursa iki cevap birleşir. Randevu alırken akış önceliklidir; cevap verilince kaldığı yer korunur.
- Bilgi girilmemişse ya da soru anlaşılmazsa bot uydurmaz: "Bu konuda bilgim yok, işletmeye iletiyorum 🙏". Soru panelde **Sorular** sekmesine düşer (işletme başına en yeni 50); sahip cevabı tek adımda ek soru olarak ekler. Sahip yeni randevu bildirimlerini açtıysa ve son 24 saatte yazdıysa maskeli müşteri numarasıyla WhatsApp'tan haber alır; pencere dışındaysa şablonla gönderilmez, soru panelde bekler. Soru metni kayda yazılmaz.
- Kod: `src/sss.js`, `src/panel/sorular-page.js`. Testler: `test/sss.test.js`.

## Müşteri kartı, kasa, gün sonu ve istatistik (panel)

- **Müşteri kartı** (Müşteriler sekmesi ya da randevu ayrıntısındaki "Müşteri kartını aç"): ad, maskeli telefon, ziyaret sayısı, son ziyaret, toplam harcama, gelmeme sayısı, etiketler (VIP vb.), not ve saç/güzellik işletmelerinde "Boya / formül notu". "Aynısını tekrar ekle" son randevunun hizmet ve personeliyle formu doldurur; "WhatsApp'tan yaz" sahibin kendi telefonundan wa.me açar. Sağlık bilgisi alanı yoktur; not kutusunun altında sağlık bilgisi yazılmaması hatırlatılır.
- **Kasa:** Başlamış randevunun ayrıntısında "Ödeme al": tutar (hizmet fiyatından hazır gelir), Nakit / Kart / Havale, isteğe bağlı ek ürün satırı. Ödeme alınınca randevu "Geldi" sayılır. Tutarlar kuruş olarak saklanır.
- **Gün sonu:** Toplam, ödeme yöntemine ve personele göre dağılım, personel prim yüzdesi girildiyse tahmini prim. "Excel için indir (CSV)" (noktalı virgüllü, telefon içermez, formül enjeksiyonuna karşı kaçışlı).
- **İstatistik:** Bugün / bu hafta / bu ay: doluluk %, beklenen ciro (hizmet fiyatlarından), gerçekleşen ciro (kasa), gün × saat yoğunluk tablosu, en çok yapılan hizmetler, sadık müşteriler, gelmeme oranı, randevunun kaynağı (bot / panel / şimdi geldi).
- Veritabanı (eklemeli): `customer_cards`, `payments` tabloları, `staff.prim_yuzde`. Kod: `src/kasa.js`, `src/panel/rapor-page.js`.

## Bekleme listesi, tekrar gelme, Takvimime ekle ve randevu bağlantısı

- **Bekleme listesi:** Müşterinin istediği gün doluysa gün listesinin başında "🔔 Yer açılırsa haber ver" çıkar (müşteri başına en fazla 3 gün). Bir randevu iptal edilince (bot, panel, Ertele) bot, aynı gün ve hizmet için bekleyen ve son 24 saatte yazmış **ilk** müşteriye "✅ Bu saati al" düğmeli mesaj gönderir; saati ilk onaylayan alır (`booking.tryBook` işlemi). Pencere içinde kimse yoksa mesaj gitmez; kayıt panelde **Bekleyenler** sayfasında wa.me bağlantısıyla kalır.
- **Tekrar gelme:** Hizmet formunda "Tekrar gelme hatırlatması" (2–12 hafta). Süresi dolan ve yaklaşan randevusu olmayan müşteriler Bekleyenler sayfasında listelenir. `REBOOK_TEMPLATE` girilirse her ziyaret için bir kez şablon gönderilir (taslak ve pazarlama / İYS notu: `docs/meta-sablonlar/`).
- **Aynısını tekrar al:** Daha önce gelmiş müşteri selamlayınca menüde "🔁 Aynısını tekrar al" çıkar; aynı hizmet ve (hâlâ yapıyorsa) aynı personelle en yakın boş saatin özeti gelir, tek onayla kaydedilir.
- **Takvimime ekle:** Sohbetten alınan randevunun onay mesajında "📅 Takvimime ekle" düğmesi: `/ics/<rastgele anahtar>.ics` (bağlantıda kişisel veri yok; 2 saat önce uyarı içerir).
- **Randevu bağlantısı ve QR:** Panel → Randevu linki: `https://api.dijitalsekreterim.com.tr/r/<kısa ad>` → `wa.me/<işletmenin WhatsApp numarası>?text=Merhaba, randevu almak istiyorum`. Kısa ad Türkçe harflere uygun üretilir, benzersizdir ve değiştirilebilir. QR kod ve yazdırılabilir A5 afiş. Numara (yönetimde `wa_phone`) girilmemişse bağlantı "yakında" yazar.
- Veritabanı (eklemeli): `waitlist`, `rebook_sent` tabloları, `services.rebook_weeks`, `appointments.ics_token`, `businesses.slug`. Kod: `src/bekleme.js`, `src/panel/bekleme-page.js`.

## Güzellik merkezi (isteğe bağlı, varsayılan kapalı)

Panel → Ayarlar → "Güzellik merkezi özellikleri" ile açılır; kayıtta "Güzellik merkezi" sektörü seçilirse açık başlar. Kapalıyken kuaför / berber ve diğer işletmeler bugünkü gibi çalışır.

- **Cihaz / oda:** Panel → Cihaz / oda. Ad, tür (cihaz / oda), adet (1–10). Hizmet formunda hizmete bağlanır. Bir saat ancak uzman **ve** hizmetin gerektirdiği her cihaz / oda o sürenin tamamında boşsa önerilir; `booking.tryBook` kayıt işleminde yeniden kontrol eder (panelden girilen randevular dahil). Kaynak sayfasında önümüzdeki 7 günün randevuları.
- **Bölge seçmeli hizmet:** Hizmet formunda "Bölge seçmeli"; bölgeler (ad, dk, fiyat) hizmetin "Bölgeleri düzenle" sayfasında, lazer için hazır 12 bölgelik liste. Müşteri sohbette birden fazla bölge seçer (liste en fazla 10 satır, "Diğer bölgeler"; adları yazarak da olur). Süre = bölgeler toplamı + hazırlık; fiyat toplamı özette gösterilir; bölgeler randevuya yazılır. WhatsApp formunda (Flows) bölge seçmeli hizmet gösterilmez, sohbette alınır.
- **Seans paketi:** Panel → Paketler → Paket sat (müşteri, hizmet, seans sayısı, aralık, fiyat). Randevu "Geldi" işaretlenince bir seans düşer ("Gelmedi"ye çevrilirse geri alınır). Müşteri kartında "8 seanstan 3 kaldı". Sıradaki seans zamanı gelince (son seans + aralık) bir kez hatırlatma: pencere içindeyse serbest mesaj, dışındaysa `PACKAGE_TEMPLATE`; ikisi de yoksa gönderilmez, "Seansı yaklaşanlar" listesinde kalır. Bot "kaç seansım kaldı?" sorusunu yalnızca soran müşterinin paketleriyle cevaplar.
- **Randevu öncesi / sonrası bilgi:** Hizmet başına. Öncesi hatırlatmayla (pencere içindeki serbest mesajda), sonrası bitişten 2 saat sonra yalnızca pencere içinde ve bir kez. Lazer için düzenlenebilir taslak metinler; panelde "Bu metinler bilgilendirme amaçlıdır, tıbbi tavsiye değildir."
- **Cihaz atış kaydı:** Cihaz kullanan, başlamış randevunun ayrıntısında atış sayısı, bölge ve cihaz ayarı notu. Kaynak sayfasında aylık toplam ve bakım uyarısı (ör. her 100.000 atışta bir; yalnızca panelde). Müşteri kartında seans geçmişi. Sağlık alanı yoktur.
- **Sadece kadın müşteri** ve **uzman cinsiyeti tercihi** (personel formunda kadın / erkek; iki cinsiyetten uzman varsa bot sorar).
- **KVKK:** Bot sağlık sorusu sormaz. Müşteri sağlık bilgisi yazarsa kibar bir cevap verilir, mesaj soru listesine ya da nota kaydedilmez.
- Veritabanı (eklemeli): `resources`, `service_resources`, `appointment_resources`, `service_regions`, `packages`, `package_uses`, `package_due_sent`, `device_sessions` tabloları; `businesses.guzellik_on / sadece_kadin / uzman_cinsiyet`, `staff.gender`, `services.region_select / setup_min / before_info / after_info`, `appointments.regions_json / after_info_sent_ms`. Kod: `src/guzellik.js`, `src/panel/guzellik-page.js`.

## Google Takvim bağlantısı (isteğe bağlı, ortam değişkenleri girilene kadar kapalı)

İşletme sahibi Panel → Ayarlar → "Google Takvim bağlantısı" (ya da Randevular sayfasındaki şeritten) kendi Google hesabını bağlar. Randevular Google Takvim'e eklenir / iptalde silinir; Google Takvim'deki dolu saatlerde bot randevu vermez. Müşteri bunu görmez. Asıl takvim yine paneldeki takvimdir.

- **Google Cloud'da OAuth istemcisi oluşturma (kurucu yapar):** Google Cloud Console → yeni proje → "APIs & Services" → Library'den **Google Calendar API**'yi etkinleştirin → "OAuth consent screen": kullanıcı türü External, uygulama adı Dijital Sekreterim, kapsamlar `.../auth/calendar.events` ve `.../auth/calendar.freebusy` → "Credentials" → "Create credentials" → "OAuth client ID" → tür "Web application" → **Authorized redirect URI**: `https://api.dijitalsekreterim.com.tr/panel/google/geri-donus`.
- **Test modu:** Onay ekranı "Testing" durumundayken en fazla 100 test kullanıcısı (Google hesabı e-postası "Test users"a eklenir) bağlanabilir ve yenileme belirteçleri 7 günde bir düşebilir. Herkese açmak için Google'ın hassas Calendar kapsamları doğrulaması (gizlilik politikası bağlantısı, alan adı doğrulaması, tanıtım videosu) gerekir.
- **Ortam değişkenleri:** `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REDIRECT_URI` (yukarıdaki adresin aynısı), `TOKEN_ENC_KEY` (32 baytlık anahtar; üretmek için `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`). Anahtar değişirse kayıtlı bağlantılar çözülemez, işletmelerin yeniden bağlanması gerekir.
- **Güvenlik / KVKK:** Yetki kodu akışı + PKCE ve tek kullanımlık state (10 dk). Belirteçler AES-256-GCM ile şifreli saklanır; belirteç, etkinlik içeriği ve müşteri bilgisi kayda yazılmaz. Etkinlik başlığı "Saç kesimi – A*** (Dijital Sekreterim)" (ayarla tam ad); açıklamada hizmet ve personel; telefon yok. "Bağlantıyı kaldır" ve işletme silme belirteci Google'da iptal eder.
- **Gönderim:** Randevu oluşturma / iptali eşitleme kuyruğuna yazılır, her dakika gönderilir; hata olursa 1, 2, 4, 8 dk sonra yeniden denenir, 5 denemeden sonra durur ve panelde "Senkronizasyon bekliyor" görünür ("Şimdi yeniden dene"). Google'ın arızası randevu almayı hiçbir zaman engellemez.
- **Dolu saatler:** freeBusy, işletme başına 2 dakikalık önbellekle (her gelen WhatsApp mesajından önce ve her dakika) okunur; boş saat hesabından ve bot / WhatsApp formu kaydından düşülür (kayıt işlemi önbellekteki son veriyle yeniden kontrol eder). Bizim Google'a eklediğimiz randevular çift sayılmaz. Google'a ulaşılamazsa yalnızca kendi verimiz kullanılır. Sahibin panelden girdiği randevu Google'daki dolu saati yok sayabilir.
- Veritabanı (eklemeli): `google_links`, `google_oauth_state`, `google_queue` tabloları, `appointments.google_event_id`, `businesses.google_bar_hidden`. Kod: `src/google-takvim.js`, `src/panel/google-page.js`.

## Personel girişi ve paneli ana ekrana ekleme

- **Personel girişi:** Panel → Personel → personelin kartında "Panel girişi daveti oluştur". Tek kullanımlık, 72 saat geçerli bağlantı ("WhatsApp'tan gönder" düğmesiyle). Personel bağlantıyı açıp e-posta ve şifresini belirler; hesabı "personel" rolündedir ve personel kaydına bağlıdır. Yalnızca kendi takvimini ("Takvimim") görür, kendine randevu ekler, kendi randevusunda Geldi / Gelmedi ve (güzellik merkezinde) atış kaydı girer, kendi şifresini değiştirir. Ayarlar, hizmetler, personel, müşteriler, kasa, istatistik, abonelik ve iptal kapalıdır; başka personelin randevusu (ve müşterisinin telefonu) hiç görünmez. Personel pasif yapılırsa paneli açılmaz; "Girişi kaldır" hesabı ve oturumlarını siler.
- **Ana ekrana ekle (PWA):** `/panel/manifest.webmanifest`, `/panel/sw.js` (kapsam `/panel/`), `/panel/cevrimdisi` ve simgeler (paket ya da ikili dosya olmadan bellekte üretilen PNG). Hizmet çalışanı panel sayfalarını önbelleğe almaz (kişisel veri); bağlantı yokken yalnızca çevrimdışı sayfasını gösterir. Randevular sayfasında Türkçe "ana ekranınıza ekleyin" ipucu (kullanıcı başına kapatılabilir). Kayıt betiği yalnızca randevular sayfasında yüklenir; kurulum sihirbazı JavaScript'siz kalır.
- **Web Push yok:** Yeni randevu bildirimi için tarayıcı bildirimi (VAPID + aes128gcm) bu sürümde yapılmadı; sahip bildirimleri WhatsApp'tan gelmeye devam ediyor.
- Veritabanı (eklemeli): `panel_users.staff_id`, `panel_users.pwa_hint_hidden`, `panel_tokens.staff_id`. Kod: `src/panel/personel-giris.js`, `src/panel/pwa.js`.

## Yapay zekâ ile akıcı cevap (deneme, varsayılan kapalı)

Akıllı cevaplarla aynı kurallar, daha doğal dil: bot müşterinin işletmeyle ilgili sorusunu yalnızca panelde girilen bilgilerle (adres, saatler, hizmetler, fiyatlar, personel, ek bilgiler, ek sorular) cevaplar. Bilgi yoksa model `BILGI_YOK` döndürür ve kural tabanlı akış çalışır ("Bu konuda bilgim yok, işletmeye iletiyorum 🙏", soru "Cevaplanamayan sorular"a düşer). Yapay zekâ randevu oluşturmaz, değiştirmez, iptal etmez; randevu isteği ve randevu adımları her zaman önceliklidir. Adres ve yorum soruları (harita / yorum düğmesi) kural tabanlı kalır.

- **Açmak için:** Coolify'da `ANTHROPIC_API_KEY` ve `AI_ENABLED=1`. Sonra her işletme kendi panelinde Sorular sayfasındaki "Yapay zekâ ile akıcı cevap (deneme)" kutusunu işaretler. İki anahtardan biri kapalıysa ya da anahtar yoksa hiç istek gitmez.
- **KVKK:** Yalnızca maskelenmiş mesaj metni, işletme bilgileri ve bu sohbetin son birkaç maskelenmiş mesajı (bellekte, 30 dk) gönderilir. Telefon, WhatsApp adı, müşteri notu, başka müşterilerin randevuları gönderilmez. Mesajdaki telefon, e-posta, T.C. kimlik, IBAN ve kart benzeri numaralar `[gizlendi]` olur. Anahtar, istek ve cevap metni kayda yazılmaz. **Canlıda açmadan önce sitedeki KVKK aydınlatma metnine yurt dışındaki yapay zekâ hizmetine (Anthropic) metin aktarımı eklenmeli** (bu PR'da site metinlerine dokunulmadı).
- **Güvenlik ve maliyet:** en fazla 300 belirteç, 8 sn zaman aşımı; hata, zaman aşımı ya da sınırda kural tabanlı cevap. İşletme başına günlük sınır (`AI_DAILY_LIMIT`, varsayılan 200), müşteri başına saatte 20. İşletme bilgisi bloğu önbelleğe alınabilir (prompt caching). Günlük çağrı sayısı işletme başına saklanır (yalnızca sayı) ve Sorular sayfasında görünür.
- Veritabanı (eklemeli): `businesses.ai_on`, `ai_usage` tablosu. Kod: `src/yapay-zeka.js`.

## Personel

Panel → **Personel** sayfasından işletme personel ekler: ad, isteğe bağlı kısa açıklama (ör. "Kadın saç"), aktif/pasif, yapabildiği hizmetler (hiçbiri seçilmezse tüm hizmetler), kendi çalışma saatleri (yoksa işletme saatleri; işletme saatlerinin dışına taşamaz, eski kayıtlar da boş saat hesabında işletme saatleriyle kırpılır), haftalık izin günü ve izinli tarihler.

- **Personel yoksa** her şey eskisi gibi: tek takvim, işletme saatleri.
- **Personel varsa** boş saatler ve çakışma personel bazında hesaplanır: aynı saatte farklı personele ayrı randevu alınabilir, aynı personele alınamaz. Kontrol ve kayıt tek işlemde yapılır, eşzamanlı isteklerde çift randevu oluşmaz. Personel eklenmeden önce alınmış (personelsiz) randevular o saatte tüm personeli meşgul sayar.
- **"Müşteriye personel seçtir"** (varsayılan kapalı): kapalıyken bot personel sormaz, randevu o saatte boş olan ve hizmeti yapan bir personele otomatik verilir; müşteri bir ad yazarsa ve o kişi boşsa ona verilir. Açıkken (en az 2 aktif personel varsa) bot sektöre göre sorar (ör. "Hangi kuaförümüzden hizmet almak istersiniz?"), altında personel düğmeleri ya da listesi ve "Farketmez" seçeneği olur. Soru metni panelden değiştirilebilir; boşsa sektörün varsayılanı kullanılır.
- **Takvim görünümü:** "Randevular" sayfası varsayılan olarak haftalık takvimi açar; "Liste / Takvim" ve "Gün / Hafta" seçimi çerezde hatırlanır (eski `?g=` liste bağlantıları listeyi açar). Satırlar çalışma saatlerine göre 30 dakikadır, kapalı günler gri. Kutuya dokununca randevu ayrıntısı ve iptal; boş hücreye dokununca gün, saat ve (filtre varsa) personel dolu "Randevu ekle" açılır. Personel varsa filtre ve personele göre renk vardır. Yalnızca sunucuda üretilen HTML + CSS (src/panel/calendar.js).
- **Kayıt sektörleri:** Kuaför, Berber, Güzellik salonu, Diş kliniği, Veteriner, Pilates/Spor, Halı saha, Oto servis, Diğer. Berber "Saç kesimi (30), Saç + sakal (45), Sakal (15)" ile başlar ve "Hangi berberimizden…" diye sorar. Halı saha her gün 10:00–24:00, saat başı aralık ve "Saha kiralama (60 dk)" ile başlar; sahalar Personel sayfasından eklenir, saha seçtirme açık gelir ve soru "Hangi sahayı istersiniz?" olur. Eski "Kuaför/Berber" değeri Kuaför sayılır. Yönetici işletmenin sektörünü sonradan değiştirebilir (hizmetler ve saatler aynı kalır). Gece yarısı kapanışı veride "24:00", çalışma saatleri formunda "00:00" yazılır.
- Bot "Ahmet", "ahmetle", "Ahmet'e", "Ahmet Bey", "Ayşe Hanım", yazım hatalı adlar ve "yarın 3'te Ahmet'e saç kesimi" gibi tek mesajı anlar; "usta, abi, abla, bey, hanım, hoca, doktor, dr" gibi hitaplar yok sayılır.
- Onay özeti, hatırlatma, sahip bildirimi, günlük özet ve panel listesi personel adını unvansız gösterir (ör. "Saç kesimi · Ahmet"). Panel randevu listesinde personele göre filtre, elle randevu ekranında personel seçimi vardır.

## Kapasite, bekleme süreli hizmet ve hazırlık süresi

- **Aynı anda kaç müşteri** (Panel → Ayarlar, `businesses.parallel_capacity`, 1–20, varsayılan 1): Aktif personeli olmayan işletmede koltuk/çalışan sayısı. Bir saat, o anda üst üste binen randevu sayısı kapasiteden azken boştur. Personel varsa her personel aynı anda bir müşteri alır ve bu alan dikkate alınmaz (sayfada not görünür).
- **Bekleme süreli hizmet** (Panel → Hizmetler, "Bu hizmette bekleme süresi var"): Uygulama, bekleme ve bitiriş süreleri (`active_before_min`, `wait_min`, `active_after_min`; `duration_min` her zaman toplam). Müşteri tek randevu ve toplam süre görür. Personel yalnızca uygulama ve bitiriş kısmında meşguldür; bekleme süresine tamamen sığan başka bir randevu aynı personele verilebilir. Haftalık takvimde bekleme kısmı çizgili ve "Bekleme" yazılı görünür.
- **Randevular arası hazırlık süresi** (Panel → Ayarlar, `businesses.buffer_min`: Yok / 5 / 10 / 15 dk): Her randevunun sonuna o personel ya da koltuk için eklenir, müşteriye gösterilmez. Son randevu kapanışta bitebilir; hazırlık kapanıştan sonraya taşabilir.
- **En erken randevu** seçenekleri 15 / 30 / 60 / 120 dk (varsayılan 60). Listede olmayan eski bir değer "(mevcut)" olarak korunur.
- Hizmet süresi saat aralığına tam bölünmüyorsa (ör. 45 dk, 30 dk aralık) Hizmetler ve Ayarlar sayfasında 15 dk önerisi çıkar. Yeni kuaför ve berber kayıtları 15 dk aralıkla başlar.
- Randevu satırına alındığı andaki bekleme ve hazırlık bilgisi yazılır (`wait_start_ms`, `wait_end_ms`, `block_end_ms`); sonradan ayar değişse de eski randevuların doluluğu değişmez. Eski randevularda bu sütunlar boştur ve eskisi gibi tek parça sayılır.
- **Onay anında yeniden kontrol:** Sohbet ve form aynı giriş noktasından (`src/booking.js` → `tryBook`) geçer. İşletmenin askıda olup olmadığı, hizmet, en erken süre, randevu penceresi, çalışma saatleri, personel durumu, kapasite, bekleme ve hazırlık süresi kayıtla aynı `BEGIN IMMEDIATE` işleminde güncel değerlerle kontrol edilir; iki müşteri son yeri aynı anda onaylasa da biri alır.

## WhatsApp formu (Flows)

Müşteri soru-cevap yerine WhatsApp içinde açılan tek bir formdan randevu alabilir (src/flows.js).

- **Form:** Ekran 1 "Randevu": hizmet, (müşteriye personel seçtirme açık ve en az 2 aktif personel varsa) personel ("Farketmez" ilk seçenek), takvim (CalendarPicker; yalnızca boş saati olan günler seçilebilir, randevu penceresi dışı kapalı), boş saatler, ad soyad. Hizmet, personel ya da tarih değişince boş saatler aynı ekranda sunucudan gelir (data_exchange). Ekran 2 "Özet": "Randevuyu onayla". Randevu sohbetteki akışla aynı kurallarla kaydedilir (çift randevu korumalı); saat bu arada dolduysa özette hata görünür ve geri okuyla ilk ekrana dönülür. Başarılıysa form kapanır, sohbete normal onay mesajı gider; hatırlatma ve sahip bildirimi normal akıştaki gibi çalışır. Flow JSON sürümü 7.3, `data_api_version` 4.0.
- **Kutucuklar:** Boş saatler 2–20 arasıysa tek seçimli kutucuk (ChipsSelector) olarak gösterilir; ilk kutucuk en yakın saattir ("⚡ 10:30 (en yakın)"). 1 saat ya da 20'den fazla saat varsa (Meta sınırı: en az 2, en fazla 20 seçenek) eski açılır liste kullanılır. Hizmetler 2–6 arasıysa kutucuk, değilse açılır liste. Kutucukla açılır liste aynı formda durur, hangisinin görüneceğine sunucu karar verir (`*_gorunur` alanları).
- **Ne zaman gönderilir:** İşletmenin taslak ya da yayınlanmış formu varsa "Randevu al" düğmesi ve "randevu almak istiyorum" gibi ipuçsuz mesajlar "📅 Randevu al" düğmeli form mesajı gönderir. Gün/saat/hizmet yazılmışsa ("yarın 15:00 saç kesimi"), form yoksa ya da gönderilemezse düğmeli/listeli akış aynen çalışır. "Randevularım" ve iptal düğmeli akışta kalır.
- **Uç nokta:** `POST /flows`. RSA-OAEP (SHA-256) ile AES anahtarı, AES-128-GCM ile gövde çözülür; cevap ters çevrilmiş IV ile şifrelenip base64 düz metin döner. `X-Hub-Signature-256` APP_SECRET ile doğrulanır (hatalıysa 432); şifre çözülemezse 421; geçersiz ya da süresi geçmiş flow_token 427. ping, INIT, data_exchange, BACK ve hata bildirimleri karşılanır.
- **flow_token:** işletme kimliği + müşteri anahtarı, HMAC-SHA256 ile imzalı, 24 saat geçerli. Sunucu yalnızca kendi ürettiğini kabul eder.
- **Çift onay koruması:** Aynı formdan aynı onay tekrar gelirse (Meta yeniden denemesi, çift dokunma, sunucu yeniden başlaması) ikinci randevu açılmaz. Kayıt `flow_confirmations` tablosunda tutulur (flow_token'ın yalnızca sha256 özeti), 24 saat sonra silinir.
- **Anahtarlar:** İlk çalışmada veritabanı klasöründe (`/app/data`) `flows_private.pem` (600 izinli), `flows_public.pem` ve `flows_token.key` (600) üretilir. Repoya ve kayıtlara yazılmaz; kalıcı depolama silinirse yeniden üretilir ve form yeniden kurulmalıdır.
- **Kurulum (yönetim paneli, yalnızca yönetici):** İşletme düzenleme sayfasında "WhatsApp formu" bölümü: WABA kimliğini kaydedin, "WhatsApp formunu kur" ile public key numaraya yüklenir (`/{PHONE_NUMBER_ID}/whatsapp_business_encryption`), form WABA altında oluşturulur ya da güncellenir ve uç nokta bağlanır; Meta'nın doğrulama hataları ekranda gösterilir. "Yayınla" geri alınamaz ve onay kutusu ister; yayınlanan form değiştirilemediği için sonraki kurulum yeni bir taslak oluşturur. Graph API çağrıları sunucudaki `WHATSAPP_TOKEN` ile yapılır.

## Abonelik iptali ve hukuki onaylar

- **Aboneliği iptal et** (Panel → Abonelik): onay sayfasında iptalin geçerli olacağı tarih gösterilir. İptal edilince hizmet ödenen (ya da deneme) döneminin sonuna kadar sürer, otomatik yenileme kapanır (`businesses.cancel_requested_ms`, `cancel_at_ms`, `auto_renew`). Dönem bitince panel görüntüleme moduna geçer, bot müşteriye işletmeyi aramasını söyler, hatırlatmalar beklemeye alınır. Dönem bitmeden "İptali geri al" ile her şey eski haline döner.
- Dönem sonu: deneme süresindeyse deneme bitişi; yöneticinin işletme sayfasına girdiği "Ödenen dönemin bitişi" (`paid_until_ms`); o da yoksa kayıt tarihine göre aylık/yıllık dönemin sonu.
- Kayıtlı kartla otomatik çekim yok (her dönemin ödemesi işletmenin onayıyla yapılır), bu yüzden iptalde PayTR tarafında durdurulacak bir şey yok. İptal ve geri alma `src/odeme.js` içindeki kancaları çağırır (`cancelRecurring`, `resumeRecurring`); ileride tekrarlayan ödeme gelirse bunlar doldurulur. Yeni bir dönem için ödeme yapılırsa bekleyen iptal kalkar.
- **Kayıt onayları:** KVKK Aydınlatma Metni bir onay değil, bilgilendirmedir: formda bağlantı olarak gösterilir. Kullanım Koşulları + Mesafeli Satış Sözleşmesi + Ön Bilgilendirme Formu ayrı ve zorunlu bir kutuyla kabul edilir. Hangi metnin hangi sürümünün ne zaman gösterildiği/kabul edildiği `legal_acceptances` tablosunda saklanır (`src/legal.js`, `VERSIONS`). Ödeme adımında Mesafeli Satış Sözleşmesi ve Ön Bilgilendirme Formu için ayrı zorunlu kutu vardır; kabul `context: "odeme"` ile aynı tabloya yazılır.

## Abonelik ödemesi (PayTR)

İşletme sahibi paketini panelden aylık ya da yıllık (12 ay kullanım, 10 aylık ücret; indirim kodu uygulanmaz) öder (Panel → **Abonelik**). PayTR iFrame API kullanılır (https://dev.paytr.com/iframe-api); kart bilgisi PayTR'nin sayfasına girilir, bize hiç gelmez.

- **Fiyatlar:** Başlangıç 399, Profesyonel 899, İşletme 1.899 TL/ay + %20 KDV. Tutar her zaman sunucuda paket tablosundan hesaplanır (`src/odeme.js`, `quote`); formdan yalnızca paket, indirim kodu ve sözleşme onayı alınır. Net, KDV ve toplam ayrı ayrı kuruş olarak `abonelik_odemeleri` tablosunda saklanır.
- **Akış:** "Ödemeye geç" → sunucu bekleyen kaydı açar ve PayTR'den token ister (`POST https://www.paytr.com/odeme/api/get-token`, 10 sn zaman aşımı) → `/panel/odeme/baslat` sayfasında PayTR iframe'i açılır (yalnızca bu sayfada CSP `frame-src` / `script-src` PayTR'ye izin verir). Ödemeden sonra PayTR kullanıcıyı `/panel/odeme/sonuc` ya da `/panel/odeme/hata` sayfasına yönlendirir; bu sayfalar yalnızca durumu gösterir, sonuç sayfası 60 saniye boyunca durumu sorar.
- **Bildirim URL:** `POST /odeme/paytr/bildirim` (oturum ve CSRF yok). `hash = base64(HMAC-SHA256(merchant_oid + merchant_salt + status + total_amount, merchant_key))` sabit zamanlı karşılaştırmayla doğrulanır. Yanlış özet ya da bilinmeyen sipariş 400 döner ve kayda yalnızca kısa bir kod yazılır. Doğru bildirimlere (tekrar gelenler dahil) düz metin `OK` döner. Aynı sipariş numarası ikinci kez işlenmez (UNIQUE + aynı işlemde durum kontrolü). Abonelik yalnızca bu bildirimle değişir.
- **Dönem:** Başarılı ödemede dönem bitişi `max(şimdi, ödenen dönem bitişi, deneme bitişi) + 1 ay` olur (İstanbul saatiyle aynı gün; 31 Ocak + 1 ay = 28/29 Şubat), paket ayarlanır, deneme işletmesi aktif olur, bekleyen iptal kalkar. Yöneticinin verdiği askı ya da iptal kararı ödemeyle değişmez (bu işletmeler online ödeme formu görmez).
- **Ek süre:** İlk ödemeyle işletmede ödeme takibi açılır (`businesses.odeme_takibi = 1`). Ödenen dönem bitince `GRACE_DAYS` gün (varsayılan 3) uyarıyla açık kalır, sonra panel görüntüleme moduna geçer ve bot yeni randevu almaz. Ödeme takibi açık olmayan eski işletmeler bugünkü gibi devam eder.
- **Uyarılar:** Denemenin bitmesine bir gün kala ve son gün, ödenen dönemin bitmesine 3 gün kala ve ek sürede panelin üstünde "Paketi seç ve öde" düğmeli uyarı çıkar. Deneme ya da ödeme süresi bitse de Abonelik sayfası açıktır ve ödeme yapılabilir.
- **Plan değişikliği:** Seçilen paket ödemeyle birlikte hemen geçerli olur; kısmi dönem farkı hesaplanmaz.
- **İndirim kodları:** Yönetim → **İndirim kodları**. Kod, yüzde (1–100) ya da sabit TL, kaç ödeme boyunca geçerli (1 = yalnızca ilk ödeme, N ay ya da süresiz), toplam kullanım limiti (kaç işletme), son kullanma tarihi ve işletme başına bir kez. Kod büyük/küçük harf, boşluk ve Türkçe İ/ı farkı gözetmeden eşleşir. İşletme Abonelik sayfasında kodu "Uygula" ile dener, üstü çizili fiyat ve yeni toplam görünür. Kod ilk başarılı ödemede işletmeye bağlanır ve sonraki aylarda kendiliğinden uygulanır; kod ve indirim her ödeme kaydında saklanır. Kullanım limiti, bekleyen ödemeler de sayılarak ödeme kaydıyla aynı veritabanı işleminde kontrol edilir (yarım kalan ödemenin ayırdığı hak 40 dakika sonra serbest kalır). Repoda hiçbir kod yazılı değildir; kodlar yalnızca yönetim panelinden oluşturulur.
- **Yönetici ödemeleri:** Yönetim → **Ödemeler**: tüm işletmelerin ödemeleri, duruma göre süzme, bu ayın net / KDV / toplamı (test modundaki ödemeler hariç). **Ödeme kaydet (havale)** dönemi aynı şekilde uzatır ve yöntem "Havale / EFT" olarak kaydedilir.
- **Fatura:** E-arşiv fatura bu sürümde yok; fatura şimdilik elle kesilir. Ödemeler listesinde muhasebe için tarih, işletme, net, KDV, toplam ve sipariş numarası var.
- **Muhasebe kaydı:** `abonelik_odemeleri` işletme silinse de kalır (sütun `isletme_id`, işletme adı kayıtta).
- **KVKK:** Kart bilgisi bize gelmez. Kayıtlara e-posta, ad, telefon, adres, token ya da özet yazılmaz; yalnızca işletme numarası ve kısa durum kodları yazılır.
- **PayTR panelinde:** Destek & Kurulum → Ayarlar → **Bildirim URL Ayarı**: `https://api.dijitalsekreterim.com.tr/odeme/paytr/bildirim`.

## İşletmeyi silme (yalnızca yönetici)

Yönetim → işletme → "Tehlikeli bölge" → **İşletmeyi sil**. Onay sayfasında işletmenin adı büyük-küçük harf dahil aynen yazılır (POST + CSRF).

- Silmeden önce veritabanının tutarlı bir kopyası alınır: `/app/data/backups/silme-oncesi-YYYYMMDD-HHMM-<id>.db` (İstanbul saati; `BACKUP_DIR` varsa oraya). Yedek alınamazsa hiçbir şey silinmez. Bu dosyalar gece yedeği temizliğine girmez; gerekince elle silin.
- Tek işlemde işletmenin tüm satırları silinir: randevular, hatırlatma ve yorum kayıtları, form onayları, müşteriler, konuşma oturumları, personel ve hizmet eşleşmeleri, hizmetler, personel/bildirim ayarları, panel kullanıcıları, oturumları ve davet/şifre bağlantıları. Tablolar şemadan bulunur (`business_id`, `user_id`, `appointment_id`, `staff_id`, `service_id` sütunları), ileride eklenen tablolar da kapsanır (`src/isletme-sil.js`).
- Yöneticinin kendi işletmesi ve yönetici hesabı olan işletmeler silinemez. Kayda yalnızca `İşletme silindi: id=<id>` yazılır.

## Maskot "Takvi" ve kurulum rehberi

- Takvi, `src/takvi.js` içinde elle yazılmış tek bir satır içi SVG'dir (resim dosyası ve kütüphane yok, 10 KB altı). Adı yalnızca `NAME` sabitinde. Logo sürümünde el yok; rehber sürümünde iki küçük kol var. Pozlar sınıfla seçilir: `idle`, `point-left/right/up/down`, `wave`, `thumbs-up`, `check`, `smile`, `thinking`, `celebrate`. Animasyonlar yalnızca CSS transform/opacity; "hareketi azalt" açıksa durağan.
- Stil `/panel/static/takvi.css`, tur betiği `/panel/static/rehber.js` olarak sunulur (CSP gereği satır içi betik yok). JavaScript kapalıysa panel aynen çalışır.
- Kendi kaydolan işletmede (sihirbaz bittikten sonra) ilk girişte spot ışıklı tur açılır: Hizmetler → Çalışma saatleri → Personel (isteğe bağlı) → İşletme bilgileri ve Google yorum linki → WhatsApp numaranız (bildirimler) → Kendinize test mesajı. "İleri", "Geri", "Şimdilik geç", "2 / 6"; Esc kapatır.
- Tur durumu panel kullanıcısı başına `takvi_rehber` tablosunda tutulur. Biten adım bir kez kutlanır; tümü bitince "Kurulum tamam!" mesajı çıkar.
- Randevular sayfasında "Kurulum %X" kartı eksik adımlara bağlantı verir, hepsi bitince kaybolur. Personel, hizmet ve randevu listesi boşken Takvi doğru düğmeyi gösterir.
- Sağ altta "Takvi'ye sor": sayfaya özel sabit ipuçları (yapay zeka yok) ve "Rehberi tekrar başlat".
- Sihirbazdan önce açılmış eski işletmelerde tur kendiliğinden açılmaz, kart ve kutlama gösterilmez.

## Kalıcı depolama (önemli)

Randevular SQLite dosyasında tutulur: `/app/data/bot.db`. Coolify'da uygulamaya **Persistent Storage** ekleyip hedef yolu `/app/data` yapın. Eklenmezse her yeni yayında randevular silinir.

## Komutlar

- `npm start`: botu başlatır
- `npm test`: testleri çalıştırır
- `TZ=America/New_York npm test`: sunucu saat diliminden bağımsızlığı doğrular
- Zamanlama özellik testi (`test/zamanlama-ozellik.test.js`): tohumlu 2000 rastgele işletme ve randevu dizisi. Başka tohumla: `ZAMANLAMA_TOHUM=7 ZAMANLAMA_TUR_SAYISI=10000 node --test test/zamanlama-ozellik.test.js`; tek turu yeniden çalıştırmak için `ZAMANLAMA_TUR=33`.

## Klasörler

- `server.js`: webhook sunucusu
- `src/flow.js`: konuşma akışı
- `src/slots.js`: boş saat hesaplama
- `src/occupancy.js`: doluluk modeli (kapasite, bekleme süreli hizmet, hazırlık süresi)
- `src/booking.js`: randevu kaydı için ortak giriş noktası (onay anında kurallar işlem içinde)
- `src/db.js`: veritabanı
- `src/whatsapp.js`: WhatsApp API
- `src/interactive.js`: düğme ve liste mesajları (Meta sınırları, sayfalama, düz metin yedeği)
- `src/reminders.js`: randevu hatırlatmaları
- `src/staff.js`: personel, personel ayarları ve çalışma saatleri
- `src/paytr.js`: PayTR iFrame API istemcisi (token, sepet, bildirim özeti)
- `src/odeme.js`: abonelik ödemeleri (tutar, dönem uzatma, bildirim, havale)
- `src/indirim.js`: indirim kodları
- `src/panel/odeme-page.js`, `src/panel/odeme-admin.js`: ödeme sayfaları ve yönetici ödemeleri / indirim kodları
- `src/panel/`: işletme sahibi paneli (`router.js` sayfalar, `auth.js` güvenlik, `views.js` HTML, `db.js` panel tabloları)
- `test/`: testler

## Google yorum isteği

İşletme, panel → **İşletme bilgileri** sayfasına Google yorum bağlantısını (Google İşletme Profili → "Yorum iste") girerse, randevu bittikten `REVIEW_DELAY_HOURS` (varsayılan 3) saat sonra müşteriye bir kez nazik bir yorum mesajı gider. Herkese sorulur (yalnızca memnun müşteriye sormak Google kurallarına aykırıdır), ödül vaat edilmez. Aynı müşteriye 30 günde en fazla bir istek; 48 saatten eski randevular ve elle eklenen (telefonsuz) randevular atlanır. Müşteri son 24 saatte yazmadıysa `REVIEW_TEMPLATE` (onaylı şablon: {{1}} işletme, {{2}} hizmet, {{3}} bağlantı) varsa o kullanılır, yoksa atlanır.

## Kapalı günler ve randevu değiştirme

- **Kapalı günler:** Panelde Çalışma saatleri sayfasının altından tek gün ya da tarih aralığı eklenir (`businesses.closed_dates_json`). O gün bot, WhatsApp formu ve personel takvimi randevu vermez. Bir günün çalışma aralıkları her yerde `src/kapali.js` içindeki `ranges()` ile okunur; haftalık saatleri doğrudan okumayın. Alınmış randevular silinmez, panel uyarır.
- **Randevu değiştirme:** "ertele", "randevumu yarın 16'ya al" gibi mesajlarda önce yeni saat alınır, sonra eski randevu iptal edilir.
- **İşletmeye iletilen mesajlar:** Gecikme, yetkiliyle görüşme ve KVKK / mesaj istememe talepleri Sorular sayfasına yazılır; sahip son 24 saatte yazdıysa WhatsApp'tan da bildirilir.
