import { Link } from "react-router-dom";

export default function KvkkPage() {
  return (
    // Own scroll container: html/body/#root are overflow: hidden, so without it
    // the text below the first screen could not be reached on any device.
    <div style={{ height: "100%", overflowY: "auto", paddingBottom: "env(safe-area-inset-bottom, 0px)" }}>
    <div style={{ maxWidth: 720, margin: "0 auto", padding: "40px 24px", fontFamily: "var(--font-sans)", color: "var(--text-primary)", lineHeight: 1.7 }}>
      <div style={{ marginBottom: 24 }}>
        <Link to="/register" style={{ color: "var(--accent)", fontSize: 13, textDecoration: "none" }}>← Kayıt sayfasına dön</Link>
      </div>
      <h1 style={{ fontSize: 24, fontWeight: 700, marginBottom: 8 }}>Kişisel Verilerin Korunması (KVKK)</h1>
      <p style={{ color: "var(--text-secondary)", fontSize: 13, marginBottom: 32 }}>Son güncelleme: Aralık 2026</p>

      <h2 style={{ fontSize: 16, fontWeight: 600, marginTop: 28, marginBottom: 8 }}>1. Veri Sorumlusu</h2>
      <p style={{ fontSize: 14, color: "var(--text-secondary)" }}>Interlisan uygulaması kapsamında kişisel verileriniz, 6698 sayılı Kişisel Verilerin Korunması Kanunu (KVKK) uyarınca <strong>Mesut Ertaş</strong> tarafından veri sorumlusu sıfatıyla işlenmektedir. İletişim: ertasmesut71@gmail.com</p>

      <h2 style={{ fontSize: 16, fontWeight: 600, marginTop: 28, marginBottom: 8 }}>2. Toplanan Veriler</h2>
      <p style={{ fontSize: 14, color: "var(--text-secondary)" }}>Ad-soyad (görünen ad), e-posta adresi veya telefon numarası, tercih edilen dil, profil fotoğrafı (isteğe bağlı), gönderilen mesajlar ve sohbet geçmişi, rehber eşleştirme için yüklenen telefon numaraları (isteğe bağlı), sesli mesajlar ve yüklenen medya dosyaları.</p>

      <h2 style={{ fontSize: 16, fontWeight: 600, marginTop: 28, marginBottom: 8 }}>3. Verilerin İşlenme Amacı</h2>
      <p style={{ fontSize: 14, color: "var(--text-secondary)" }}>Kimlik doğrulama ve hesap yönetimi, gerçek zamanlı çok dilli mesajlaşma hizmetinin sunulması, yapay zeka destekli çeviri ve asistan özelliklerinin çalıştırılması, hizmet güvenliğinin sağlanması.</p>

      <h2 style={{ fontSize: 16, fontWeight: 600, marginTop: 28, marginBottom: 8 }}>4. Verilerin Aktarılması</h2>
      <p style={{ fontSize: 14, color: "var(--text-secondary)" }}>Verileriniz hizmetin sunulması amacıyla aşağıdaki yurt dışı hizmet sağlayıcılara aktarılabilir: yapay zeka ve çeviri için OpenAI ve Anthropic (ABD), ödeme işlemleri için Stripe (ABD), SMS doğrulama için Twilio (ABD), altyapı ve barındırma için Render (ABD; veritabanı Frankfurt, Almanya), medya dosyalarının (fotoğraf, video, sesli mesaj) saklanması için Cloudflare (ABD; veriler Batı Avrupa). Bu aktarımlar yalnızca hizmetin işleyişi için zorunlu olan ölçüde yapılır.</p>

      <h2 style={{ fontSize: 16, fontWeight: 600, marginTop: 28, marginBottom: 8 }}>5. Haklarınız</h2>
      <p style={{ fontSize: 14, color: "var(--text-secondary)" }}>KVKK'nın 11. maddesi uyarınca; verilerinize erişme, düzeltme, silme talep etme, işlemeyi kısıtlama ve itiraz etme haklarına sahipsiniz. Bu haklarınızı kullanmak için aşağıdaki iletişim adresine başvurabilirsiniz. Hesabınızı uygulama içinden Profil &gt; Hesabımı sil adımıyla dilediğiniz zaman silebilirsiniz.</p>

      <h2 style={{ fontSize: 16, fontWeight: 600, marginTop: 28, marginBottom: 8 }}>6. Saklama Süresi</h2>
      <p style={{ fontSize: 14, color: "var(--text-secondary)" }}>Verileriniz hesabınız aktif olduğu sürece saklanır. Hesabınızı sildiğinizde ad, e-posta, telefon, şifre, profil fotoğrafı ve hakkınızda bilgisi, oturum ve bildirim kayıtlarınız, engelleme ve liste bilgileriniz silinir; aktif aboneliğiniz iptal edilir. Gönderdiğiniz mesajlar ve medya dosyaları, sohbetin diğer taraflarının kayıtlarının bütünlüğü için 'Silinmiş kullanıcı' adıyla saklanmaya devam eder. Açık rıza kaydınız (onay tarihi ve metin sürümü) yasal yükümlülükler kapsamında saklanır.</p>

      <h2 style={{ fontSize: 16, fontWeight: 600, marginTop: 28, marginBottom: 8 }}>7. İletişim</h2>
      <p style={{ fontSize: 14, color: "var(--text-secondary)" }}>KVKK kapsamındaki talepleriniz için: <strong>ertasmesut71@gmail.com</strong></p>

      <div style={{ marginTop: 48, paddingTop: 24, borderTop: "1px solid var(--border)" }}>
        <Link to="/register" style={{ color: "var(--accent)", fontSize: 13, textDecoration: "none" }}>← Kayıt sayfasına dön</Link>
      </div>
    </div>
    </div>
  );
}
