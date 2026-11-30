# LinguaChat — Claude Code Kuralları

## Proje
Express + Prisma + React. PostgreSQL (Render). Stripe ödeme entegrasyonu.

## Çalışma düzeni
- Tüm commit'ler main dalına gider
- Her işten sonra git push yapılır (Render otomatik deploy eder)
- Minimal değişiklik: sadece gereken satırları değiştir, dosyayı baştan yazma
- Her değişiklikten önce ilgili dosyayı oku
- FULL REGRESSION: .env değerlerini boşaltarak çalıştır (tüm testler geçmeli). Bash / Windows Git Bash, proje kökünde:
  args=(); for n in $(grep -oE '^[[:space:]]*(export[[:space:]]+)?[A-Za-z_][A-Za-z0-9_]*=' .env | sed -E 's/^[[:space:]]*(export[[:space:]]+)?//; s/=$//'); do args+=("$n="); done; env "${args[@]}" npx jest --no-coverage --forceExit
  (Sadece değişken adları okunur, değerler okunmaz ve yazdırılmaz; her değişken boş değerle Jest'e verilir.)

## Kalıcı kurallar (veritabanı ve sistem)
- Sistemi bozabilecek komutlardan kaçın; çalışan uygulamanın bağlı olduğu hiçbir şeyi silme ya da değiştirme
- Canlı DB'de önce yalnızca okuma yap; yazma işlemi ancak raporlayıp onay aldıktan sonra
- Migration'lar yalnızca ekleme yapar (CREATE TABLE / ADD COLUMN / CREATE INDEX); --accept-data-loss, migrate reset, db push, DROP yok
- Her migration önce yerel Docker DB'de, açıkça yazılmış yerel adresle denenir
- Klasörleri toptan silme (rm -rf / Remove-Item -Recurse yok); sadece bu oturumda oluşturulan dosyaları tek tek sil
- Mevcut kullanıcı, sohbet ve mesaj verisi silinemez

## ASLA
- .env dosyalarının içeriğini yazdırma (değişken adları okunabilir, değerler hayır)
- Varsayım yapma; emin değilsen sor
- Aynı düzeltmeyi iki kez deneme; ikinci denemede farklı açı dene
- İkinci deneme de başarısız olursa dur ve ek log iste

## Commit attribution
Her commit mesajının sonuna şu satırı ekle:
Co-Authored-By: Claude <noreply@anthropic.com>

(Model adı her oturumda farklı olabilir, sabit "Claude" yaz)

## Durum (30 Kasım 2026, main @ 41f7a7b0)
- Tamamlananlar (28-30 Kasım):
  - KVKK onay kaydı
  - Gizlilik (publicUser)
  - R2 medya
  - Hesap silme (anonimleştirme)
  - SMS ile şifre sıfırlama
  - Profilde şifre değiştirme
  - token_version
  - SMS limiti DB'de
  - Log açıkları kapatıldı
  - Mobil kaydırma
  - Push teşhis logları ve service worker düzeltmesi
- Ertelenen:
  - Push bildirimleri (Play Store'da FCM ile)
  - VAPID anahtarı yenilenecek
- Kararlar:
  - Hedef kitle bireyler ve işletmeler
  - Çevirili sesli/görüntülü arama
  - Adil kullanım sınırı: ücretsiz günde 500, Plus günde 3.000 çeviri (mesaj değil; grupta her farklı hedef dil ayrı bir çeviri sayılır)
  - İsim Interlisan olacak
- Sıradaki adım: 1. aşama güvenlik
  - A: üyelik kontrolleri
  - B: medya erişimi
  - C: hatalı çeviri önbelleği
  - D: grup yönetimi
  - Ek olarak npm audit / multer 2.x / Node 22 raporu

## Aşamalar
1. Güvenlik (A-D yukarıda)
2. Maliyet ve kurallar: Haiku 5.5, kota, Kullanım Koşulları, yönetici paneli
3. Marka ve ödeme: Interlisan, SMTP, iyzico/Paddle
4. Play Store ve farklar
