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

## ASLA
- .env dosyalarının içeriğini yazdırma (değişken adları okunabilir, değerler hayır)
- Varsayım yapma; emin değilsen sor
- Aynı düzeltmeyi iki kez deneme; ikinci denemede farklı açı dene
- İkinci deneme de başarısız olursa dur ve ek log iste

## Commit attribution
Her commit mesajının sonuna şu satırı ekle:
Co-Authored-By: Claude <noreply@anthropic.com>

(Model adı her oturumda farklı olabilir, sabit "Claude" yaz)
