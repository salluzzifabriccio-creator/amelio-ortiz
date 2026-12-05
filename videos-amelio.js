/*
 * Videos de los autos: se suben al Worker "amelio-videos" (Cloudflare R2, gratis hasta 10 GB).
 * Uso (solo en el admin):
 *   VideosAmelio.subir(file, onProgreso)  -> Promise<url>
 *   VideosAmelio.borrar(url)              -> Promise (no falla si no se pudo)
 */
(function () {
  "use strict";

  // Dirección del Worker. Se completa al crearlo en Cloudflare.
  var URL_WORKER = window.AO_VIDEOS_URL || "https://videos.amelioortizautos.com";
  var MAX_MB = 95;

  function token() {
    var sb = window.__SUPABASE__;
    if (!sb) return Promise.reject(new Error("Sin conexión con el panel. Recargá la página."));
    return sb.auth.getSession().then(function (r) {
      var t = r && r.data && r.data.session && r.data.session.access_token;
      if (!t) throw new Error("Tu sesión venció. Volvé a entrar al admin.");
      return t;
    });
  }

  function tipoDe(file) {
    if (file.type) return file.type;
    var ext = (file.name || "").split(".").pop().toLowerCase();
    return { mp4: "video/mp4", mov: "video/quicktime", m4v: "video/x-m4v", webm: "video/webm", "3gp": "video/3gpp" }[ext] || "";
  }

  function subir(file, onProgreso) {
    if (file.size > MAX_MB * 1024 * 1024) {
      return Promise.reject(new Error("El video pesa " + Math.round(file.size / 1048576) + " MB y el máximo es " + MAX_MB + " MB. Grabá uno más corto (30 a 60 segundos)."));
    }
    var tipo = tipoDe(file);
    if (!/^video\//.test(tipo)) return Promise.reject(new Error("Ese archivo no es un video."));
    return token().then(function (t) {
      return new Promise(function (resolve, reject) {
        var xhr = new XMLHttpRequest();
        xhr.open("POST", URL_WORKER + "/subir");
        xhr.setRequestHeader("Authorization", "Bearer " + t);
        xhr.setRequestHeader("Content-Type", tipo);
        xhr.upload.onprogress = function (e) {
          if (e.lengthComputable && onProgreso) {
            try { onProgreso(Math.round((e.loaded / e.total) * 100)); } catch (err) { /* nada */ }
          }
        };
        xhr.onload = function () {
          var datos = {};
          try { datos = JSON.parse(xhr.responseText); } catch (e) { /* nada */ }
          if (xhr.status >= 200 && xhr.status < 300 && datos.url) resolve(datos.url);
          else reject(new Error(datos.error || "No se pudo subir el video (error " + xhr.status + ")."));
        };
        xhr.onerror = function () { reject(new Error("Se cortó la conexión mientras subía el video.")); };
        xhr.send(file);
      });
    });
  }

  function borrar(url) {
    if (!url || url.indexOf(URL_WORKER) !== 0) return Promise.resolve();
    return token()
      .then(function (t) { return fetch(url, { method: "DELETE", headers: { Authorization: "Bearer " + t } }); })
      .catch(function (e) { console.warn("[videos-amelio] no se pudo borrar", e); });
  }

  window.VideosAmelio = { subir: subir, borrar: borrar, URL_WORKER: URL_WORKER };
})();
