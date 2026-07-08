/*
 * crop-lib.js — Shared cropper modal used by the post editor (office.js and
 * post.js). Wraps CropperJS (loaded from the CDN in the page <head>) into a
 * small Promise-returning helper that:
 *
 *   openCropModal(file) → Promise<Blob|null>
 *
 * Aspect ratio is locked to 16:9 to match the backend Pillow target
 * (1600×900). Resolves to null when the user cancels; resolves to a JPEG
 * blob when they confirm. Falls back to the untouched file when CropperJS
 * failed to load, so the flow is robust behind flaky CDNs.
 */
export function openCropModal(file) {
  return new Promise((resolve) => {
    if (typeof window.Cropper === "undefined") {
      resolve(file);
      return;
    }

    const reader = new FileReader();
    reader.onload = (ev) => {
      const modal = document.createElement("div");
      modal.className = "crop-modal";
      modal.setAttribute("role", "dialog");
      modal.setAttribute("aria-modal", "true");
      modal.dataset.testid = "crop-modal";
      modal.innerHTML = `
        <div class="crop-modal__backdrop" data-close></div>
        <div class="crop-modal__panel">
          <button type="button" class="crop-modal__close" data-close aria-label="Fechar">×</button>
          <h3>Recorte a capa</h3>
          <p class="crop-modal__hint">Ajuste a área que aparecerá como capa. Aspecto fixo 16:9.</p>
          <div class="crop-modal__stage">
            <img id="crop-modal-img" src="${ev.target.result}" alt="Imagem para recorte"/>
          </div>
          <div class="crop-modal__controls">
            <button type="button" class="crop-modal__ctrl" data-role="zoom-out" title="Diminuir zoom" data-testid="crop-zoom-out">−</button>
            <button type="button" class="crop-modal__ctrl" data-role="zoom-in"  title="Aumentar zoom" data-testid="crop-zoom-in">+</button>
            <button type="button" class="crop-modal__ctrl" data-role="rotate"   title="Girar 90°" data-testid="crop-rotate">↻</button>
            <button type="button" class="crop-modal__ctrl" data-role="reset"    title="Resetar" data-testid="crop-reset">⤺</button>
          </div>
          <div class="crop-modal__actions">
            <button type="button" class="ui-modal__btn" data-close data-testid="crop-cancel">Cancelar</button>
            <button type="button" class="ui-modal__btn ui-modal__btn--primary" data-role="apply" data-testid="crop-apply">Recortar e continuar</button>
          </div>
        </div>
      `;
      document.body.appendChild(modal);
      const img = modal.querySelector("#crop-modal-img");
      const cropper = new window.Cropper(img, {
        aspectRatio: 16 / 9,
        viewMode: 1,
        autoCropArea: 1,
        background: false,
        movable: true,
        zoomable: true,
        rotatable: true,
        responsive: true,
      });
      const done = (blob) => {
        try { cropper.destroy(); } catch { /* ignore */ }
        modal.remove();
        resolve(blob);
      };
      modal.querySelectorAll("[data-close]").forEach((el) => el.addEventListener("click", () => done(null)));
      const onEsc = (e) => { if (e.key === "Escape") { document.removeEventListener("keydown", onEsc); done(null); } };
      document.addEventListener("keydown", onEsc);

      modal.querySelector('[data-role="zoom-in"]').addEventListener("click", () => cropper.zoom(0.1));
      modal.querySelector('[data-role="zoom-out"]').addEventListener("click", () => cropper.zoom(-0.1));
      modal.querySelector('[data-role="rotate"]').addEventListener("click", () => cropper.rotate(90));
      modal.querySelector('[data-role="reset"]').addEventListener("click", () => cropper.reset());

      modal.querySelector('[data-role="apply"]').addEventListener("click", () => {
        const canvas = cropper.getCroppedCanvas({
          width: 1600, height: 900,
          imageSmoothingEnabled: true, imageSmoothingQuality: "high",
          fillColor: "#000",
        });
        if (!canvas) { done(null); return; }
        canvas.toBlob((blob) => {
          if (!blob) { done(null); return; }
          done(blob);
        }, "image/jpeg", 0.9);
      });
    };
    reader.readAsDataURL(file);
  });
}
