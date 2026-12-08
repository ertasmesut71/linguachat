/**
 * Terms of Use text (TR / EN), shown on /terms.
 * `version` must equal TERMS_VERSION in server/utils/terms.js: bump both together
 * whenever the text changes, so every user is asked to accept it again.
 *
 * Slots inside paragraphs: {company}, {email} → the values below;
 * {pricing}, {kvkk} → links to the pricing page and the KVKK notice.
 * Company name: the owner's name until the company is founded (then update here).
 */
export const TERMS_VERSION = "2026-12";
export const COMPANY_NAME = "Mesut Ertaş (Interlisan)";
export const CONTACT_EMAIL = "ertasmesut71@gmail.com";

export const TERMS = {
  tr: {
    title: "Kullanım Koşulları",
    updated: "Son güncelleme: Aralık 2026",
    links: { pricing: "Fiyatlandırma sayfası", kvkk: "KVKK Aydınlatma Metni" },
    sections: [
      { h: "1. Hizmetin tanımı", p: [
        "Interlisan, {company} tarafından sunulan, mesajları, sesli mesajları ve aramaları yapay zekâ ile farklı dillere çeviren bir mesajlaşma uygulamasıdır.",
        "Bu koşullar uygulamayı ve web sitesini kullanımınızı düzenler. Hesap oluşturarak ya da uygulamayı kullanarak bu koşulları kabul etmiş olursunuz.",
      ] },
      { h: "2. Hesap ve güvenlik", p: [
        "Kaydolurken doğru bilgi verin. Şifrenizi ve size gelen doğrulama kodlarını kimseyle paylaşmayın.",
        "Hesabınızla yapılan işlemlerden siz sorumlusunuz. Hesabınızın izniniz olmadan kullanıldığını fark ederseniz şifrenizi değiştirin ve bize haber verin.",
      ] },
      { h: "3. Yaş sınırı", p: [
        "Interlisan'ı yalnızca 18 yaşından büyükler kullanabilir. Kaydolurken 18 yaşından büyük olduğunuzu onaylarsınız.",
      ] },
      { h: "4. Yasak kullanım", p: [
        "Şunları yapmak yasaktır: spam, yani toplu ya da istenmeyen mesaj göndermek; başkalarını taciz etmek, tehdit etmek ya da rahatsız etmek; nefret söylemi; yasa dışı içerik paylaşmak; başka bir kişi ya da kurum adına izinsiz hesap açmak veya kendinizi başkası gibi göstermek.",
        "Hizmeti bozmaya, güvenliğini aşmaya ya da kullanım sınırlarını hileyle aşmaya çalışmak da yasaktır.",
      ] },
      { h: "5. Yapay zekâ çevirisi", p: [
        "Çeviriler, yazıya dökülen sesler, özetler ve diğer yapay zekâ çıktıları otomatik olarak üretilir; hatalı ya da eksik olabilir.",
        "Hukuk, sağlık ve para gibi önemli konularda bu çıktıları tek kaynak olarak kullanmayın; gerektiğinde bir uzmana ya da profesyonel bir çevirmene danışın.",
      ] },
      { h: "6. Adil kullanım ve kotalar", p: [
        "Her planın günlük ve aylık kullanım hakları vardır. Hakkınız dolduğunda çeviri gibi bazı işlemler o dönem için durabilir. Güncel haklar için: {pricing}.",
        "Hizmetin herkes için çalışmaya devam etmesi için olağan dışı yük olduğunda ücretsiz işlemleri geçici olarak durdurabiliriz.",
      ] },
      { h: "7. Ücretli abonelik ve iptal", p: [
        "Ücretli abonelik (Plus) için ödeme, yenileme ve iptal koşulları, ödeme sistemi açıldığında bu bölümde ayrıntılı olarak yazılacaktır. Güncel fiyatlar için: {pricing}.",
      ] },
      { h: "8. Hesabın askıya alınması ve kapatılması", p: [
        "Bu koşulları ihlal ederseniz hesabınızı askıya alabilir ya da kapatabiliriz.",
        "Hesabınızı dilediğiniz zaman uygulamada Profil > Hesabımı sil adımıyla kapatabilirsiniz.",
      ] },
      { h: "9. İçeriğiniz size aittir", p: [
        "Gönderdiğiniz mesajlar, dosyalar ve sesli mesajlar size aittir. Bize bunları yalnızca hizmeti sunmak için, yani iletmek, saklamak, çevirmek ve yazıya dökmek için işleme izni verirsiniz.",
        "Paylaştığınız içerikten siz sorumlusunuz.",
      ] },
      { h: "10. Kişisel veriler", p: [
        "Kişisel verilerinizin nasıl işlendiği ve haklarınız burada anlatılır: {kvkk}.",
      ] },
      { h: "11. Değişiklikler ve bildirim", p: [
        "Bu koşulları zaman zaman güncelleyebiliriz. Değişiklik olduğunda uygulamada size bildiririz; uygulamayı kullanmaya devam etmek için yeni sürümü kabul etmeniz gerekir.",
      ] },
      { h: "12. Uygulanacak hukuk", p: [
        "Bu koşullar Türkiye Cumhuriyeti hukukuna tabidir. Tüketici olarak kanundan doğan haklarınız saklıdır.",
      ] },
      { h: "13. İletişim", p: [
        "{company} — {email}",
      ] },
    ],
  },
  en: {
    title: "Terms of Use",
    updated: "Last updated: December 2026",
    links: { pricing: "Pricing page", kvkk: "KVKK Privacy Notice" },
    sections: [
      { h: "1. The service", p: [
        "Interlisan, provided by {company}, is a messaging app that uses AI to translate messages, voice messages and calls into other languages.",
        "These terms govern your use of the app and the website. By creating an account or using the app, you accept these terms.",
      ] },
      { h: "2. Your account and security", p: [
        "Give correct information when you sign up. Do not share your password or the verification codes you receive with anyone.",
        "You are responsible for what is done with your account. If you notice that your account was used without your permission, change your password and let us know.",
      ] },
      { h: "3. Age limit", p: [
        "Only people aged 18 or older may use Interlisan. When you sign up, you confirm that you are 18 or older.",
      ] },
      { h: "4. Prohibited use", p: [
        "You must not: send spam, meaning bulk or unwanted messages; harass, threaten or bother others; post hate speech; share illegal content; open an account in another person's or organisation's name without permission, or pretend to be someone else.",
        "You must also not try to disrupt the service, get around its security or trick your way past the usage limits.",
      ] },
      { h: "5. AI translation", p: [
        "Translations, transcribed voice, summaries and other AI output are produced automatically and can be wrong or incomplete.",
        "For important matters such as legal, health or money questions, do not rely on this output alone; when needed, ask an expert or a professional translator.",
      ] },
      { h: "6. Fair use and quotas", p: [
        "Each plan has daily and monthly allowances. When yours is used up, some actions such as translation may stop for that period. Current allowances: {pricing}.",
        "To keep the service running for everyone, we may pause free actions for a while when the load is unusually high.",
      ] },
      { h: "7. Paid subscription and cancellation", p: [
        "Payment, renewal and cancellation terms for the paid subscription (Plus) will be written out in this section when payments open. Current prices: {pricing}.",
      ] },
      { h: "8. Suspending and closing accounts", p: [
        "If you break these terms, we may suspend or close your account.",
        "You can close your account at any time in the app under Profile > Delete my account.",
      ] },
      { h: "9. Your content is yours", p: [
        "The messages, files and voice messages you send belong to you. You allow us to process them only to provide the service, that is, to deliver, store, translate and transcribe them.",
        "You are responsible for the content you share.",
      ] },
      { h: "10. Personal data", p: [
        "How your personal data is processed and what your rights are: {kvkk}.",
      ] },
      { h: "11. Changes and notice", p: [
        "We may update these terms from time to time. When they change, we tell you in the app; to keep using the app you need to accept the new version.",
      ] },
      { h: "12. Governing law", p: [
        "These terms are governed by the laws of the Republic of Türkiye. Your statutory rights as a consumer are not affected.",
      ] },
      { h: "13. Contact", p: [
        "{company} — {email}",
      ] },
    ],
  },
};
