/*
 * Fondo Amelio: recorta el auto de la foto y lo pone sobre un fondo de la marca.
 * Todo corre en el navegador (gratis, sin servidores ni apps pagas).
 *  - Recorte: modelo ormbg (licencia Apache-2.0) con Transformers.js (Apache-2.0).
 *  - La primera vez descarga el modelo (~44 MB); después queda guardado en el navegador.
 * Uso: FondoAmelio.procesar(file, onEstado) -> Promise<File>
 */
(function () {
  "use strict";

  var LIB_URL = window.FONDO_AMELIO_LIB || "https://cdn.jsdelivr.net/npm/@huggingface/transformers@4.3.1/dist/transformers.min.js";
  var MODELO = window.FONDO_AMELIO_MODELO || "onnx-community/ormbg-ONNX";
  var LOGO_URL = "img/logo-transparente.webp";
  var ANCHO = 1600;
  var ALTO = 1067;
  // En celulares la memoria es limitada (Safari de iPhone recarga la página si se pasa).
  var ES_IOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  var ES_MOVIL = ES_IOS || /Android|Mobile/i.test(navigator.userAgent);
  var MAX_LADO = ES_MOVIL ? 1280 : 2000; // achica fotos muy grandes antes de procesar
  var LADO_MODELO = 1024; // el recorte trabaja a esta medida

  var cargando = null; // promesa del modelo (se carga una sola vez)
  var logoImg = null;

  function estado(cb, texto) {
    try { if (cb) cb(texto); } catch (e) { /* nada */ }
  }

  function cargarModelo(onEstado) {
    if (cargando) return cargando;
    cargando = (async function () {
      estado(onEstado, "Preparando la herramienta…");
      var T = await import(LIB_URL);
      if (window.FONDO_AMELIO_WASM) T.env.backends.onnx.wasm.wasmPaths = window.FONDO_AMELIO_WASM;
      if (ES_MOVIL) { try { T.env.backends.onnx.wasm.numThreads = 1; } catch (e) { /* nada */ } }
      var progreso = function (p) {
        if (p && p.status === "progress" && p.file && /onnx/.test(p.file) && p.total) {
          estado(onEstado, "Descargando la herramienta (solo la primera vez): " + Math.round((p.loaded / p.total) * 100) + "%");
        }
      };
      var device = "wasm";
      try {
        // En iPhone la placa de video comparte memoria y Safari se cierra: usamos siempre el modo liviano.
        if (!ES_IOS && navigator.gpu && (await navigator.gpu.requestAdapter())) device = "webgpu";
      } catch (e) { device = "wasm"; }
      var modelo;
      try {
        modelo = await T.AutoModel.from_pretrained(MODELO, { dtype: window.FONDO_AMELIO_DTYPE || "uint8", device: device, progress_callback: progreso });
      } catch (e) {
        if (device === "webgpu") {
          console.warn("[fondo-amelio] WebGPU falló, uso WASM", e);
          modelo = await T.AutoModel.from_pretrained(MODELO, { dtype: window.FONDO_AMELIO_DTYPE || "uint8", device: "wasm", progress_callback: progreso });
        } else {
          throw e;
        }
      }
      var procesador = await T.AutoProcessor.from_pretrained(MODELO);
      return { T: T, modelo: modelo, procesador: procesador, device: device };
    })();
    cargando.catch(function () { cargando = null; }); // si falló, permitir reintentar
    return cargando;
  }

  function cargarLogo() {
    if (logoImg) return Promise.resolve(logoImg);
    return new Promise(function (res) {
      var img = new Image();
      img.onload = function () { logoImg = img; res(img); };
      img.onerror = function () { res(null); };
      img.src = LOGO_URL;
    });
  }

  // Dibuja la foto respetando la orientación del celular y la achica si es enorme.
  async function fotoACanvas(file) {
    var bmp = await createImageBitmap(file, { imageOrientation: "from-image" });
    var esc = Math.min(1, MAX_LADO / Math.max(bmp.width, bmp.height));
    var c = document.createElement("canvas");
    c.width = Math.round(bmp.width * esc);
    c.height = Math.round(bmp.height * esc);
    c.getContext("2d").drawImage(bmp, 0, 0, c.width, c.height);
    if (bmp.close) bmp.close();
    return c;
  }

  function canvasABlob(c, tipo, calidad) {
    return new Promise(function (res, rej) {
      c.toBlob(function (b) { b ? res(b) : rej(new Error("No se pudo generar la imagen")); }, tipo, calidad);
    });
  }

  // Deja solo la figura principal: borra manchas sueltas (restos de otros autos, carteles, etc.).
  function limpiarMascara(md, w, h, canales) {
    var paso = Math.max(1, Math.ceil(Math.max(w, h) / 400));
    var gw = Math.ceil(w / paso), gh = Math.ceil(h / paso);
    var lleno = new Uint8Array(gw * gh);
    var gx, gy;
    for (gy = 0; gy < gh; gy++) {
      for (gx = 0; gx < gw; gx++) {
        lleno[gy * gw + gx] = md[((gy * paso) * w + gx * paso) * canales] > 110 ? 1 : 0;
      }
    }
    var etiqueta = new Int32Array(gw * gh);
    var areas = [0];
    var pila = [];
    var n = 0;
    for (var i0 = 0; i0 < lleno.length; i0++) {
      if (!lleno[i0] || etiqueta[i0]) continue;
      n++;
      var area = 0;
      pila.push(i0);
      etiqueta[i0] = n;
      while (pila.length) {
        var i = pila.pop();
        area++;
        var x = i % gw, y = (i - x) / gw;
        var vec = [x > 0 ? i - 1 : -1, x < gw - 1 ? i + 1 : -1, y > 0 ? i - gw : -1, y < gh - 1 ? i + gw : -1];
        for (var v = 0; v < 4; v++) {
          var j = vec[v];
          if (j >= 0 && lleno[j] && !etiqueta[j]) { etiqueta[j] = n; pila.push(j); }
        }
      }
      areas.push(area);
    }
    if (n <= 1) return;
    var mayor = 0;
    for (var k = 1; k <= n; k++) if (areas[k] > mayor) mayor = areas[k];
    var conservar = new Uint8Array(n + 1);
    for (k = 1; k <= n; k++) conservar[k] = areas[k] >= mayor * 0.25 ? 1 : 0;
    // borrar en la máscara real lo que cae en celdas de manchas descartadas
    for (var y2 = 0; y2 < h; y2++) {
      var fy = Math.min(gh - 1, Math.floor(y2 / paso));
      for (var x2 = 0; x2 < w; x2++) {
        var e = etiqueta[fy * gw + Math.min(gw - 1, Math.floor(x2 / paso))];
        if (e && !conservar[e]) md[(y2 * w + x2) * canales] = 0;
        else if (!e) {
          // celda vacía: solo dejamos bordes suaves si tocan la figura principal
          var vecino = 0;
          for (var dy = -1; dy <= 1 && !vecino; dy++) for (var dx = -1; dx <= 1; dx++) {
            var cy = fy + dy, cx = Math.floor(x2 / paso) + dx;
            if (cy < 0 || cx < 0 || cy >= gh || cx >= gw) continue;
            var ee = etiqueta[cy * gw + cx];
            if (ee && conservar[ee]) { vecino = 1; break; }
          }
          if (!vecino) md[(y2 * w + x2) * canales] = 0;
        }
      }
    }
  }

  // Devuelve un canvas con el auto recortado (fondo transparente) y ajustado a su contorno.
  async function recortar(foto, onEstado) {
    var m = await cargarModelo(onEstado);
    estado(onEstado, "Recortando el auto…");
    // Copia chica para el recorte (sin pasar por PNG: ahorra memoria)
    var escM = Math.min(1, LADO_MODELO / Math.max(foto.width, foto.height));
    var chica = document.createElement("canvas");
    chica.width = Math.max(1, Math.round(foto.width * escM));
    chica.height = Math.max(1, Math.round(foto.height * escM));
    chica.getContext("2d").drawImage(foto, 0, 0, chica.width, chica.height);
    var idChica = chica.getContext("2d").getImageData(0, 0, chica.width, chica.height);
    var imagen = new m.T.RawImage(new Uint8ClampedArray(idChica.data.buffer), chica.width, chica.height, 4).rgb();
    idChica = null;
    chica.width = chica.height = 0;
    var entrada = await m.procesador(imagen);
    var nombreEntrada = "input_image";
    try { nombreEntrada = m.modelo.sessions.model.inputNames[0] || nombreEntrada; } catch (e) { /* nada */ }
    var entradas = {};
    entradas[nombreEntrada] = entrada.pixel_values;
    var salida = await m.modelo(entradas);
    var t = salida.output_image || salida[Object.keys(salida)[0]];
    t = t[0];
    // Algunos modelos devuelven "logits" (hay que pasarlos a 0..1), otros ya vienen en 0..1.
    var d = t.data, min = Infinity, max = -Infinity;
    for (var k = 0; k < d.length; k += 97) { if (d[k] < min) min = d[k]; if (d[k] > max) max = d[k]; }
    if (min < -0.01 || max > 1.01) t = t.sigmoid();
    var tensor = t.mul(255).to("uint8");
    try { if (entrada.pixel_values.dispose) entrada.pixel_values.dispose(); } catch (e) { /* nada */ }
    var mascara = await m.T.RawImage.fromTensor(tensor).resize(foto.width, foto.height);
    var md = mascara.data;
    var canales = mascara.channels || 1;

    limpiarMascara(md, foto.width, foto.height, canales);

    var ctx = foto.getContext("2d");
    var datos = ctx.getImageData(0, 0, foto.width, foto.height);
    var px = datos.data;
    var minX = foto.width, minY = foto.height, maxX = -1, maxY = -1;
    for (var y = 0; y < foto.height; y++) {
      for (var x = 0; x < foto.width; x++) {
        var i = y * foto.width + x;
        var a = md[i * canales];
        // borde un poco más definido
        a = Math.max(0, Math.min(255, Math.round((a - 24) * 1.12)));
        px[i * 4 + 3] = a;
        if (a > 60) {
          if (x < minX) minX = x; if (x > maxX) maxX = x;
          if (y < minY) minY = y; if (y > maxY) maxY = y;
        }
      }
    }
    if (maxX < 0 || (maxX - minX) * (maxY - minY) < foto.width * foto.height * 0.03) {
      throw new Error("No se encontró un vehículo claro en la foto");
    }
    ctx.putImageData(datos, 0, 0);
    var pad = 4;
    minX = Math.max(0, minX - pad); minY = Math.max(0, minY - pad);
    maxX = Math.min(foto.width - 1, maxX + pad); maxY = Math.min(foto.height - 1, maxY + pad);
    var rec = document.createElement("canvas");
    rec.width = maxX - minX + 1;
    rec.height = maxY - minY + 1;
    rec.getContext("2d").drawImage(foto, minX, minY, rec.width, rec.height, 0, 0, rec.width, rec.height);
    return rec;
  }

  // Fondo de estudio con los colores de Amelio Ortiz.
  function dibujarFondo(ctx, piso) {
    var W = ANCHO, H = ALTO;
    var g = ctx.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, "#27447f");
    g.addColorStop(0.5, "#15284f");
    g.addColorStop(0.7, "#0f1d3c");
    g.addColorStop(1, "#08112a");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, W, H);

    // luz de estudio detrás del auto
    var luz = ctx.createRadialGradient(W / 2, H * 0.42, 0, W / 2, H * 0.42, W * 0.62);
    luz.addColorStop(0, "rgba(140, 175, 240, 0.30)");
    luz.addColorStop(1, "rgba(140, 175, 240, 0)");
    ctx.fillStyle = luz;
    ctx.fillRect(0, 0, W, H);

    // piso
    var horizonte = piso - H * 0.22;
    var pisoG = ctx.createLinearGradient(0, horizonte, 0, H);
    pisoG.addColorStop(0, "rgba(20, 36, 72, 0)");
    pisoG.addColorStop(0.35, "rgba(20, 36, 72, 0.55)");
    pisoG.addColorStop(1, "rgba(8, 16, 38, 1)");
    ctx.fillStyle = pisoG;
    ctx.fillRect(0, horizonte, W, H - horizonte);

    // brillo del piso bajo el auto
    ctx.save();
    ctx.translate(W / 2, piso);
    ctx.scale(1, 0.18);
    var brillo = ctx.createRadialGradient(0, 0, 0, 0, 0, W * 0.48);
    brillo.addColorStop(0, "rgba(160, 190, 245, 0.22)");
    brillo.addColorStop(1, "rgba(160, 190, 245, 0)");
    ctx.fillStyle = brillo;
    ctx.beginPath();
    ctx.arc(0, 0, W * 0.48, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
  }

  function dibujarLogo(ctx, logo) {
    if (!logo) return;
    var w = 290;
    var h = w * (logo.naturalHeight / logo.naturalWidth);
    ctx.save();
    ctx.globalAlpha = 0.95;
    ctx.shadowColor = "rgba(0,0,0,0.45)";
    ctx.shadowBlur = 18;
    ctx.drawImage(logo, ANCHO - w - 56, 48, w, h);
    ctx.restore();
    // línea dorada de la marca
    ctx.fillStyle = "#E2C441";
    ctx.fillRect(ANCHO - w - 56, 48 + h + 14, 64, 4);
  }

  function sombraContorno(auto, dx, dy, dw, dh, W, H) {
    var a = auto.getContext("2d").getImageData(0, 0, auto.width, auto.height).data;
    var esc = dw / auto.width;
    var puntos = [];
    var pasoX = Math.max(1, Math.round(auto.width / 240));
    for (var x = 0; x < auto.width; x += pasoX) {
      for (var y = auto.height - 1; y >= 0; y--) {
        if (a[(y * auto.width + x) * 4 + 3] > 120) { puntos.push([dx + x * esc, dy + y * esc]); break; }
      }
    }
    function dibujar(grosor, extra) {
      var c = document.createElement("canvas");
      c.width = W; c.height = H;
      var g = c.getContext("2d");
      if (puntos.length < 2) return c;
      g.fillStyle = "#000";
      g.beginPath();
      g.moveTo(puntos[0][0] - extra, puntos[0][1] - grosor * 0.4);
      for (var i = 0; i < puntos.length; i++) g.lineTo(puntos[i][0], puntos[i][1] - grosor * 0.4);
      g.lineTo(puntos[puntos.length - 1][0] + extra, puntos[puntos.length - 1][1] - grosor * 0.4);
      for (var k = puntos.length - 1; k >= 0; k--) g.lineTo(puntos[k][0] + (k === puntos.length - 1 ? extra : 0), puntos[k][1] + grosor);
      g.lineTo(puntos[0][0] - extra, puntos[0][1] + grosor);
      g.closePath();
      g.fill();
      return c;
    }
    return { ancha: dibujar(Math.max(14, dh * 0.07), dw * 0.03), contacto: dibujar(Math.max(5, dh * 0.018), 0) };
  }

  function componer(auto, logo) {
    var W = ANCHO, H = ALTO;
    var c = document.createElement("canvas");
    c.width = W; c.height = H;
    var ctx = c.getContext("2d");
    var piso = Math.round(H * 0.8);
    dibujarFondo(ctx, piso);

    var esc = Math.min((W * 0.84) / auto.width, (H * 0.6) / auto.height);
    var dw = auto.width * esc, dh = auto.height * esc;
    var dx = (W - dw) / 2, dy = piso - dh;

    // sombra: sigue el borde de abajo del auto (así respeta la perspectiva de fotos en diagonal)
    var piso2 = sombraContorno(auto, dx, dy, dw, dh, W, H);
    ctx.save();
    ctx.filter = "blur(18px)";
    ctx.globalAlpha = 0.55;
    ctx.drawImage(piso2.ancha, 0, 0);
    ctx.filter = "blur(5px)";
    ctx.globalAlpha = 0.8;
    ctx.drawImage(piso2.contacto, 0, 0);
    ctx.restore();

    ctx.drawImage(auto, dx, dy, dw, dh);
    dibujarLogo(ctx, logo);
    return c;
  }

  async function procesar(file, onEstado) {
    var foto = await fotoACanvas(file);
    var auto = await recortar(foto, onEstado);
    estado(onEstado, "Armando la foto con el fondo Amelio…");
    var logo = await cargarLogo();
    var final = componer(auto, logo);
    var blob = await canvasABlob(final, "image/jpeg", 0.88);
    var nombre = "amelio-" + (file.name || "foto").replace(/\.[^.]+$/, "") + ".jpg";
    return new File([blob], nombre, { type: "image/jpeg" });
  }

  window.FondoAmelio = {
    procesar: procesar,
    precargar: function (onEstado) { return cargarModelo(onEstado); },
  };
})();
