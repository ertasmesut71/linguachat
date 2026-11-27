# LinguaChat — Claude Code Kuralları

## Proje
Express + Prisma + React. PostgreSQL (Render). Stripe ödeme entegrasyonu.

## Çalışma düzeni
- Tüm commit'ler main dalına gider
- Her işten sonra git push yapılır (Render otomatik deploy eder)
- Minimal değişiklik: sadece gereken satırları değiştir, dosyayı baştan yazma
- Her değişiklikten önce ilgili dosyayı oku
- FULL REGRESSION: npx jest --no-coverage --forceExit (tüm testler geçmeli)

## ASLA
- .env dosyalarının içeriğini yazdırma (değişken adları okunabilir, değerler hayır)
- Varsayım yapma; emin değilsen sor
- Aynı düzeltmeyi iki kez deneme; ikinci denemede farklı açı dene
- İkinci deneme de başarısız olursa dur ve ek log iste

## Commit attribution
Co-Authored-By: Claude Sonnet 4.6 <noreply@anthropic.com>
Claude-Session: https://claude.ai/code/session_01Dun1MDv2MWWMoxvEcNk8nd
