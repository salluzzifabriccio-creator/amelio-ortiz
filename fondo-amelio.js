/*
 * Fondo Amelio: recorta el auto de la foto y lo pone sobre un fondo de la marca.
 *  - Recorte: Cloudflare Images (segment=foreground, modelo BiRefNet) a través del Worker de Amelio.
 *    Es gratis hasta 5.000 fotos por mes y no traba el celular.
 *  - Si la foto es de un detalle (interior, motor, rueda) o el recorte sale raro, queda la original.
 * Uso: FondoAmelio.procesar(file, onEstado) -> Promise<File>
 *      Si no conviene poner fondo, rechaza con un error que tiene .motivo ("detalle" | "recorte").
 */
(function () {
  "use strict";

  var URL_RECORTE = (window.AO_VIDEOS_URL || "https://videos.amelioortizautos.com") + "/recortar";
  var LOGO_URL = "img/logo-transparente.webp";
  var ANCHO = 1600;
  var ALTO = 1200; // 4:3, igual que las tarjetas del catálogo
  var ES_IOS = /iPad|iPhone|iPod/.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);
  var ES_MOVIL = ES_IOS || /Android|Mobile/i.test(navigator.userAgent);
  var MAX_LADO = ES_MOVIL ? 1600 : 2000; // achica fotos muy grandes antes de mandarlas

  var logoImg = null;

  function estado(cb, texto) {
    try { if (cb) cb(texto); } catch (e) { /* nada */ }
  }

  function noConviene(motivo, texto) {
    var e = new Error(texto);
    e.motivo = motivo;
    return e;
  }

  async function token() {
    var sb = window.__SUPABASE__;
    if (!sb || !sb.auth) throw new Error("No hay sesión del admin");
    var r = await sb.auth.getSession();
    var t = r && r.data && r.data.session && r.data.session.access_token;
    if (!t) throw new Error("La sesión venció: volvé a entrar al admin");
    return t;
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

  // Se queda con la figura principal: borra manchas sueltas (otros autos, carteles, etc.).
  // alfa: Uint8ClampedArray (RGBA) — trabaja sobre el canal 3.
  function limpiarMascara(px, w, h) {
    var paso = Math.max(1, Math.ceil(Math.max(w, h) / 400));
    var gw = Math.ceil(w / paso), gh = Math.ceil(h / paso);
    var lleno = new Uint8Array(gw * gh);
    var gx, gy;
    for (gy = 0; gy < gh; gy++) {
      for (gx = 0; gx < gw; gx++) {
        lleno[gy * gw + gx] = px[((gy * paso) * w + gx * paso) * 4 + 3] > 110 ? 1 : 0;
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
    var total = 0, mayor = 0;
    for (var k = 1; k <= n; k++) { total += areas[k]; if (areas[k] > mayor) mayor = areas[k]; }
    var info = { piezas: n, partePrincipal: total ? mayor / total : 0 };
    if (n <= 1) return info;
    var conservar = new Uint8Array(n + 1);
    for (k = 1; k <= n; k++) conservar[k] = areas[k] >= mayor * 0.25 ? 1 : 0;
    for (var y2 = 0; y2 < h; y2++) {
      var fy = Math.min(gh - 1, Math.floor(y2 / paso));
      for (var x2 = 0; x2 < w; x2++) {
        var fx = Math.min(gw - 1, Math.floor(x2 / paso));
        var e = etiqueta[fy * gw + fx];
        if (e && !conservar[e]) px[(y2 * w + x2) * 4 + 3] = 0;
        else if (!e) {
          var vecino = 0;
          for (var dy = -1; dy <= 1 && !vecino; dy++) for (var dx = -1; dx <= 1; dx++) {
            var cy = fy + dy, cx = fx + dx;
            if (cy < 0 || cx < 0 || cy >= gh || cx >= gw) continue;
            var ee = etiqueta[cy * gw + cx];
            if (ee && conservar[ee]) { vecino = 1; break; }
          }
          if (!vecino) px[(y2 * w + x2) * 4 + 3] = 0;
        }
      }
    }
    return info;
  }

  // Cuánto del borde de la foto toca el auto (0..1) en cada lado.
  function bordes(px, w, h) {
    function lado(n, idx) {
      var c = 0;
      for (var i = 0; i < n; i++) if (px[idx(i) * 4 + 3] > 140) c++;
      return c / n;
    }
    return {
      arriba: lado(w, function (x) { return 2 * w + x; }),
      abajo: lado(w, function (x) { return (h - 3) * w + x; }),
      izq: lado(h, function (y) { return y * w + 2; }),
      der: lado(h, function (y) { return y * w + (w - 3); }),
    };
  }

  // Devuelve un canvas con el auto recortado (fondo transparente) y ajustado a su contorno.
  async function recortar(foto, onEstado) {
    estado(onEstado, "Recortando el auto…");
    var envio = await canvasABlob(foto, "image/jpeg", 0.9);
    var t = await token();
    var res;
    try {
      res = await fetch(URL_RECORTE, { method: "POST", headers: { Authorization: "Bearer " + t, "Content-Type": "image/jpeg" }, body: envio });
    } catch (e) {
      throw new Error("Sin conexión con el recortador");
    }
    if (!res.ok) {
      var msg = "El recortador respondió " + res.status;
      try { var j = await res.json(); if (j && j.error) msg = j.error; } catch (e) { /* nada */ }
      throw new Error(msg);
    }
    var png = await res.blob();
    var bmp = await createImageBitmap(png);
    var w = bmp.width, h = bmp.height;
    var c = document.createElement("canvas");
    c.width = w; c.height = h;
    var ctx = c.getContext("2d");
    ctx.drawImage(bmp, 0, 0);
    if (bmp.close) bmp.close();
    var datos = ctx.getImageData(0, 0, w, h);
    var px = datos.data;

    var info = limpiarMascara(px, w, h);
    var minX = w, minY = h, maxX = -1, maxY = -1, opacos = 0;
    for (var y = 0; y < h; y++) {
      for (var x = 0; x < w; x++) {
        if (px[(y * w + x) * 4 + 3] > 60) {
          opacos++;
          if (x < minX) minX = x; if (x > maxX) maxX = x;
          if (y < minY) minY = y; if (y > maxY) maxY = y;
        }
      }
    }
    var b = bordes(px, w, h);
    var cubre = opacos / (w * h);
    var cajaAncho = (maxX - minX + 1) / w;
    // Reglas para no arruinar fotos que no son del auto entero:
    if (maxX < 0 || cubre < 0.04 || cajaAncho < 0.25) throw noConviene("recorte", "No se encontró el auto entero");
    if (b.arriba > 0.12 || b.izq > 0.2 || b.der > 0.2 || b.abajo > 0.45 || cubre > 0.72) {
      throw noConviene("detalle", "Es una foto de cerca o el auto sale cortado");
    }
    if (info.partePrincipal < 0.8) throw noConviene("recorte", "El recorte salió en pedazos");

    ctx.putImageData(datos, 0, 0);
    var pad = 4;
    minX = Math.max(0, minX - pad); minY = Math.max(0, minY - pad);
    maxX = Math.min(w - 1, maxX + pad); maxY = Math.min(h - 1, maxY + pad);
    var rec = document.createElement("canvas");
    rec.width = maxX - minX + 1;
    rec.height = maxY - minY + 1;
    rec.getContext("2d").drawImage(c, minX, minY, rec.width, rec.height, 0, 0, rec.width, rec.height);
    c.width = c.height = 0;
    return rec;
  }

  // Logo con "Ortiz" en azul (el original es blanco y no se ve sobre la pared clara).
  var logoPared = null;
  function prepararLogoPared(logo) {
    if (logoPared || !logo) return logoPared;
    var c = document.createElement("canvas");
    c.width = logo.naturalWidth; c.height = logo.naturalHeight;
    var g = c.getContext("2d");
    g.drawImage(logo, 0, 0);
    var d = g.getImageData(0, 0, c.width, c.height);
    var px = d.data;
    for (var i = 0; i < px.length; i += 4) {
      var r = px[i], gg = px[i + 1], b = px[i + 2];
      var max = Math.max(r, gg, b), min = Math.min(r, gg, b);
      if (px[i + 3] > 0 && max > 150 && max - min < 45) { px[i] = 19; px[i + 1] = 36; px[i + 2] = 74; }
    }
    g.putImageData(d, 0, 0);
    logoPared = c;
    return c;
  }

  // Estudio claro: pared blanca con el logo grande y piso de baldosas en damero, con perspectiva.
  function dibujarFondo(ctx, horizonte, logo) {
    var W = ANCHO, H = ALTO;

    // pared blanca con luz pareja
    var pared = ctx.createLinearGradient(0, 0, 0, horizonte);
    pared.addColorStop(0, "#f2f3f5");
    pared.addColorStop(0.5, "#fbfbfc");
    pared.addColorStop(1, "#eeeff2");
    ctx.fillStyle = pared;
    ctx.fillRect(0, 0, W, horizonte);
    var lados = ctx.createLinearGradient(0, 0, W, 0);
    lados.addColorStop(0, "rgba(120,128,145,0.16)");
    lados.addColorStop(0.25, "rgba(120,128,145,0)");
    lados.addColorStop(0.75, "rgba(120,128,145,0)");
    lados.addColorStop(1, "rgba(120,128,145,0.16)");
    ctx.fillStyle = lados;
    ctx.fillRect(0, 0, W, horizonte);

    // logo grande en la pared
    var lp = prepararLogoPared(logo);
    if (lp) {
      var altoFuente = lp.height * 0.68;
      var lw = W * 0.5, lh = lw * (altoFuente / lp.width);
      ctx.save();
      ctx.globalAlpha = 0.95;
      ctx.drawImage(lp, 0, 0, lp.width, altoFuente, (W - lw) / 2, horizonte * 0.08, lw, lh);
      ctx.restore();
    }

    // sombra suave donde la pared toca el piso
    var zocalo = ctx.createLinearGradient(0, horizonte - 60, 0, horizonte);
    zocalo.addColorStop(0, "rgba(90,96,110,0)");
    zocalo.addColorStop(1, "rgba(90,96,110,0.18)");
    ctx.fillStyle = zocalo;
    ctx.fillRect(0, horizonte - 60, W, 60);

    // piso: baldosas en damero proyectadas con una cámara a la altura de un auto
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, horizonte, W, H - horizonte);
    ctx.clip();
    ctx.fillStyle = "#7d828a";
    ctx.fillRect(0, horizonte, W, H - horizonte);
    var f = W * 0.95, alturaCam = 1;
    var zMin = (f * alturaCam) / (H - horizonte);
    var lado = 0.42;
    function aPantalla(X, Z) { return [W / 2 + (f * X) / Z, horizonte + (f * alturaCam) / Z]; }
    var zIni = Math.floor(zMin / lado) * lado;
    var semilla = 7;
    function azar() { semilla = (semilla * 9301 + 49297) % 233280; return semilla / 233280; }
    for (var z = zIni, fila = 0; z < 70; z += lado, fila++) {
      var z2 = z + lado;
      var yA = horizonte + (f * alturaCam) / z;
      if (yA - (horizonte + (f * alturaCam) / z2) < 0.6) break;
      var xMax = (W / 2) * (z2 / f) + lado;
      var col0 = Math.floor(-xMax / lado);
      for (var c = col0; c * lado < xMax; c++) {
        var X1 = c * lado, X2 = X1 + lado;
        var a = aPantalla(X1, z), b = aPantalla(X2, z), cc = aPantalla(X2, z2), d = aPantalla(X1, z2);
        var oscura = (c + fila) % 2 === 0;
        var base = oscura ? 104 : 138;
        var v = base + Math.round((azar() - 0.5) * 10);
        ctx.fillStyle = "rgb(" + v + "," + (v + 3) + "," + (v + 9) + ")";
        ctx.beginPath();
        ctx.moveTo(a[0], a[1]); ctx.lineTo(b[0], b[1]); ctx.lineTo(cc[0], cc[1]); ctx.lineTo(d[0], d[1]);
        ctx.closePath();
        ctx.fill();
        ctx.strokeStyle = "rgba(40,44,52,0.35)";
        ctx.lineWidth = Math.max(0.4, 2.2 * (zMin / z));
        ctx.stroke();
      }
    }
    // luz: más clara al fondo, más oscura adelante, brillo bajo el auto
    var luz = ctx.createLinearGradient(0, horizonte, 0, H);
    luz.addColorStop(0, "rgba(235,238,244,0.55)");
    luz.addColorStop(0.35, "rgba(235,238,244,0.08)");
    luz.addColorStop(1, "rgba(10,14,24,0.35)");
    ctx.fillStyle = luz;
    ctx.fillRect(0, horizonte, W, H - horizonte);
    var brillo = ctx.createRadialGradient(W / 2, horizonte + (H - horizonte) * 0.3, 0, W / 2, horizonte + (H - horizonte) * 0.3, W * 0.5);
    brillo.addColorStop(0, "rgba(255,255,255,0.18)");
    brillo.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = brillo;
    ctx.fillRect(0, horizonte, W, H - horizonte);
    ctx.restore();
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
    var horizonte = Math.round(H * 0.6);
    var piso = Math.round(H * 0.86);
    dibujarFondo(ctx, horizonte, logo);

    var esc = Math.min((W * 0.92) / auto.width, (H * 0.62) / auto.height);
    var dw = auto.width * esc, dh = auto.height * esc;
    var dx = (W - dw) / 2, dy = piso - dh;

    // sombra: sigue el borde de abajo del auto (así respeta la perspectiva de fotos en diagonal)
    var piso2 = sombraContorno(auto, dx, dy, dw, dh, W, H);
    ctx.save();
    ctx.beginPath();
    ctx.rect(0, horizonte, W, H - horizonte); // la sombra va solo en el piso
    ctx.clip();
    // sombra general debajo del auto (como en un estudio con luz desde arriba)
    ctx.save();
    ctx.translate(dx + dw / 2, piso - dh * 0.03);
    ctx.scale(1, Math.max(0.06, Math.min(0.16, (dh * 0.12) / (dw * 0.55))));
    var debajo = ctx.createRadialGradient(0, 0, 0, 0, 0, dw * 0.56);
    debajo.addColorStop(0, "rgba(10, 12, 18, 0.55)");
    debajo.addColorStop(0.6, "rgba(10, 12, 18, 0.28)");
    debajo.addColorStop(1, "rgba(10, 12, 18, 0)");
    ctx.fillStyle = debajo;
    ctx.beginPath();
    ctx.arc(0, 0, dw * 0.56, 0, Math.PI * 2);
    ctx.fill();
    ctx.restore();
    ctx.filter = "blur(16px)";
    ctx.globalAlpha = 0.85;
    ctx.drawImage(piso2.ancha, 0, 0);
    ctx.filter = "blur(4px)";
    ctx.globalAlpha = 1;
    ctx.drawImage(piso2.contacto, 0, 0);
    ctx.drawImage(piso2.contacto, 0, 0);
    ctx.restore();

    ctx.drawImage(auto, dx, dy, dw, dh);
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
    precargar: function () { return Promise.resolve(); },
  };
})();
