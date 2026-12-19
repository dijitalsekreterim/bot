# Dijital Sekreterim bot

WhatsApp Cloud API üzerinden çalışan randevu botu. Müşteri yazar; bot hizmet, gün ve boş saat sorar, onaylanınca randevuyu kaydeder. Çakışan randevuya izin vermez, müşteri kendi randevularını görüp iptal edebilir.

## Ortam değişkenleri (Coolify → Environment Variables)

Gizli bilgiler koda yazılmaz:

- `VERIFY_TOKEN`: Meta webhook doğrulama kelimesi
- `WHATSAPP_TOKEN`: Meta erişim token'ı
- `APP_SECRET`: Meta uygulama gizli anahtarı (imza kontrolü için, mutlaka girin)
- `DEMO_PHONE_NUMBER_ID`: Test numarasının "Phone number ID"si. Girilirse bu numaraya "Demo Kuaför" adlı örnek işletme ve 3 hizmet otomatik eklenir.
- `DEMO_BUSINESS_NAME` (isteğe bağlı): Örnek işletmenin adı
- `REMINDER_TEMPLATE` (isteğe bağlı): Meta'da onaylanmış hatırlatma şablonunun adı (Türkçe, gövdede 3 değişken: {{1}} işletme, {{2}} gün ve saat, {{3}} hizmet). Girilmezse müşteri son 24 saatte yazmadıysa hatırlatma atlanır.

## Hatırlatmalar

Bot her dakika randevuları kontrol eder; randevudan 24 saat ve 2 saat önce müşteriye hatırlatma gönderir. WhatsApp kuralı gereği müşteri son 24 saatte yazdıysa düz mesaj, yazmadıysa onaylı şablon kullanılır. Son anda alınan randevulara gereksiz hatırlatma gitmez, iptal edilenlere hiç gitmez.

## Kalıcı depolama (önemli)

Randevular SQLite dosyasında tutulur: `/app/data/bot.db`. Coolify'da uygulamaya **Persistent Storage** ekleyip hedef yolu `/app/data` yapın. Eklenmezse her yeni yayında randevular silinir.

## Komutlar

- `npm start`: botu başlatır
- `npm test`: testleri çalıştırır

## Klasörler

- `server.js`: webhook sunucusu
- `src/flow.js`: konuşma akışı
- `src/slots.js`: boş saat hesaplama
- `src/db.js`: veritabanı
- `src/whatsapp.js`: WhatsApp API
- `src/reminders.js`: randevu hatırlatmaları
- `test/`: testler
