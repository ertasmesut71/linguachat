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
  - Tek istisna (3 Aralık 2026 onaylı): süresi dolmuş kaybolan mesajlar (expires_at < şimdi) ve yalnızca onlara bağlı kayıt/dosyalar PURGE_MODE=live iken kalıcı silinebilir. Başka hiçbir veri silinmez.
- Hesap askıya alma (admin paneli, eklendi): askıya alınan hesap server/middleware/authenticate.js'te 401 dönmeli; engellenen hesap da (ACCOUNT_SUSPENDED / ACCOUNT_BANNED, server/utils/accountStatus.js; giriş, yenileme, SMS girişi, eşleştirme ve socket 4003 de aynı). Panel /admin (users.role = admin; yetki: node server/scripts/set-admin.js <telefon veya e-posta>), her işlem admin_actions tablosuna yazılır, yönetici mesaj içeriği görmez. İstemci (authStore.initialize) oturumu sadece 401'de kapatır; 403, 429, 5xx ve ağ hatasında oturum açık kalır ve tekrar dener

## ASLA
- .env dosyalarının içeriğini yazdırma (değişken adları okunabilir, değerler hayır)
- Varsayım yapma; emin değilsen sor
- Aynı düzeltmeyi iki kez deneme; ikinci denemede farklı açı dene
- İkinci deneme de başarısız olursa dur ve ek log iste

## Commit attribution
Her commit mesajının sonuna şu satırı ekle:
Co-Authored-By: Claude <noreply@anthropic.com>

(Model adı her oturumda farklı olabilir, sabit "Claude" yaz)

## Durum (3 Aralık 2026, main @ a1100883)
- 1. aşama (güvenlik) TAMAMLANDI:
  - 400 dönen hatalı yüklemeler, d) sharp 0.35 (SVG sharp'a verilmiyor), logo ve ikonlar
  - e) SheetJS 0.20.3, vendor/xlsx-0.20.3.tgz içinden (Dockerfile npm ci'dan önce vendor/'u kopyalar)
  - PDF/Excel ayrıştırma child process'te: 20 sn süre sınırı, 512 MB bellek, en fazla 2 eşzamanlı (worker thread değil: pdf-parse'ın yerel canvas modülü worker kapanınca Node'u çökertiyor)
- Çevirili arama 1. adım push edildi (a1100883, 846 test), canlıda henüz denenmedi:
  - Zil, Kabul et / Reddet, 30 sn sonra cevapsız, meşgul, geri ara; sadece birebir sohbet
  - calls tablosu + sohbette sistem mesajı; cevapsız aramada push
  - Kabulde canlı altyazı + sesli okuma otomatik başlar
- 4 Aralık: arşiv düzeltmesi yapıldı — unhideChatForUser sadece hidden_at'i temizler; yeni mesaj ve gelen arama arşivlenmiş sohbeti arşivde bırakır (arama yine çalar, kabulde client sohbeti arşivden açar). Kişiler'den yeniden açmak bilinçli eylem: gizli + arşivden çıkarır. Test 73 doğru.
- Sıradaki:
  1. Canlıda iki cihazla arama denemesi
  2. PDF özeti canlıda "[Mock summary]" dönüyor (metin çıkarma çalışıyor) — nedeni raporlandı, düzeltme onay bekliyor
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
  - Arşivlenmiş sohbet arşivde kalır: yeni mesaj ya da gelen arama onu arşivden çıkarmaz; sadece gizlenmiş sohbet geri gelir
- Kullanım Koşulları'nda şirket adı şimdilik "Mesut Ertaş (Interlisan)", iletişim ertasmesut71@gmail.com (client/src/legal/termsContent.js). Şirket kurulunca güncellenecek; metin değişirse sürüm hem orada hem server/utils/terms.js'te birlikte artırılır
- Bekleyen (sonraya): zod 4, Sentry 11, uuid 11.1.1+; nodemailer 10 3. aşamada SMTP gelmeden önce yükseltilecek (şu an SMTP kullanılmıyor)
  - Client derleme açıkları (Capacitor CLI 6 → tar/glob, Vite 5 → esbuild): sadece build aşamasında, canlı imaja girmiyor; Capacitor 9 ve Vite büyük sürümüyle birlikte ele alınacak
  - prisma 6.19.3'te kaldı; açıklı effect ve deepmerge-ts package.json "overrides" ile yükseltildi (6.x'te düzeltilmiş sürüm yok). Prisma 7'ye geçilince bu override kaldırılır

## Aşamalar
1. Güvenlik — tamamlandı (3 Aralık)
   - Çevirili arama: güvenlik işlerinden sonra öne alındı (2. aşamadan önce). Sıra:
     1. Zil, Kabul et / Reddet, cevapsız arama — push edildi, canlıda denenecek
     2. Sunucuda doğal sesle çeviri okuma
     3. Kamera görüntüsü (ses çeviriden gelir; orijinal ses isteğe bağlı, kısık)
2. Maliyet ve kurallar: Haiku 5.5, kota, Kullanım Koşulları, yönetici paneli
3. Marka ve ödeme: Interlisan, SMTP, iyzico/Paddle
4. Play Store ve farklar
