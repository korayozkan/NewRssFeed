'use strict';

function renderSocialConnectionsHTML() {
  return `
  <div class="social-modal-backdrop" hidden>
    <section class="social-modal" role="dialog" aria-modal="true" aria-labelledby="social-modal-title">
      <header class="social-modal-header">
        <div>
          <h2 id="social-modal-title">Sosyal hesaplarını bağla</h2>
          <p>Bağladığın hesapların gönderileri anasayfa akışına eklenir.</p>
        </div>
        <button class="social-modal-close" type="button" aria-label="Kapat">×</button>
      </header>
      <div class="social-platform-list">
        <section class="social-platform-row" data-platform="youtube">
          <div class="social-platform-copy"><strong>YouTube</strong><span>Kanal URL’si veya UC ile başlayan kanal kimliği</span></div>
          <input class="social-platform-url" type="text" placeholder="youtube.com/channel/UC…" aria-label="YouTube kanal adresi veya kimliği">
          <button class="social-add-platform" type="button" data-platform="youtube">Ekle</button>
        </section>
        <section class="social-platform-row oauth-platform-row" data-platform="instagram">
          <div class="social-platform-copy"><strong>Instagram</strong><span>Profesyonel hesap bağlantısı</span></div>
          <button class="social-oauth-platform" type="button" data-platform="instagram">Bağla</button>
        </section>
        <section class="social-platform-row oauth-platform-row" data-platform="tiktok">
          <div class="social-platform-copy"><strong>TikTok</strong><span>Hesap yetkilendirmesi</span></div>
          <button class="social-oauth-platform" type="button" data-platform="tiktok">Bağla</button>
        </section>
        <section class="social-platform-row" data-platform="medium">
          <div class="social-platform-copy"><strong>Medium</strong><span>Yazar profil adresi</span></div>
          <input class="social-platform-url" type="url" placeholder="medium.com/@kullanıcı" aria-label="Medium profil adresi">
          <button class="social-add-platform" type="button" data-platform="medium">Ekle</button>
        </section>
        <section class="social-platform-row" data-platform="github">
          <div class="social-platform-copy"><strong>GitHub</strong><span>Kullanıcı veya depo adresi</span></div>
          <input class="social-platform-url" type="url" placeholder="github.com/kullanıcı" aria-label="GitHub profil adresi">
          <button class="social-add-platform" type="button" data-platform="github">Ekle</button>
        </section>
        <section class="social-platform-row" data-platform="reddit">
          <div class="social-platform-copy"><strong>Reddit</strong><span>Profil URL’si · RSS desteği 13 Kasım’da bitiyor</span></div>
          <input class="social-platform-url" type="url" placeholder="reddit.com/user/kullanıcı" aria-label="Reddit profil adresi">
          <button class="social-add-platform" type="button" data-platform="reddit">Ekle</button>
        </section>
        <section class="social-platform-row oauth-platform-row" data-platform="pinterest">
          <div class="social-platform-copy"><strong>Pinterest</strong><span>Hesap ve panolar</span></div>
          <button class="social-oauth-platform" type="button" data-platform="pinterest">Bağla</button>
        </section>
      </div>
      <p class="social-modal-note">Instagram, TikTok ve Pinterest yetkilerini hesap sağlayıcısının sayfasında onaylarsın.</p>
    </section>
  </div>`;
}
