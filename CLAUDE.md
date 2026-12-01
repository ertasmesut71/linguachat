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

## Durum (2 Aralık 2026, main @ 0f247210)
- Tamamlananlar (1-2 Aralık), hepsi canlıda:
  - 1. aşama güvenlik A-D: üyelik kontrolleri (sesli mesaj, canlı ses, çeviri, akıllı yanıt), medya/doküman/ses erişimi sadece sohbet üyelerine (media_files tabloları), hatalı çeviri önbelleğe/DB'ye yazılmıyor, grup yönetimi (admin_muted ayrı alan; susturulan üye gönderemez)
  - Medya düzeltmeleri: dosya adı (R2 metadata, Türkçe ad, Content-Disposition), medya mesajları çeviriye gitmiyor, push metni (📷 Fotoğraf vb.), grupta çeviri sonrası push hatası
  - Arayüz: fotoğraf büyütme penceresi, avatar görüntüleme, "Fotoğraf ve video" / "Belge / dosya" seçicileri
  - Bağımlılıklar: a) npm audit fix, b) Node 24 + npm ci (lock dosyaları), c) multer 2.x
  - node_modules git takibinden çıkarıldı
  - Görünen ad Interlisan (KVKK sürümü aynı: 2026-12)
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
  - Görünen ad Interlisan (repo, DB, bucket, env ve kod içi adlar değişmedi)
- Sıradaki adımlar:
  - Hatalı multipart yüklemeleri 400 dönsün
  - d) sharp 0.35, SVG'ler sharp'a verilmesin
  - e) xlsx yerine exceljs (önce plan)
  - Sonra çevirili arama (aşağıda)
- Bekleyen (sonraya): zod 4, Sentry 11; nodemailer 3. aşamada SMTP'den önce

## Aşamalar
1. Güvenlik (A-D yukarıda)
   - Çevirili arama: güvenlik işlerinden sonra öne alındı (2. aşamadan önce). Sıra:
     1. Zil, Kabul et / Reddet, cevapsız arama
     2. Sunucuda doğal sesle çeviri okuma
     3. Kamera görüntüsü (ses çeviriden gelir; orijinal ses isteğe bağlı, kısık)
2. Maliyet ve kurallar: Haiku 5.5, kota, Kullanım Koşulları, yönetici paneli
3. Marka ve ödeme: Interlisan, SMTP, iyzico/Paddle
4. Play Store ve farklar
