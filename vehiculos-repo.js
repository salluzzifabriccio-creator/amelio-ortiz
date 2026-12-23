(function () {
  "use strict";

  var BUCKET = "vehiculos";

  function getClient() {
    return window.__SUPABASE__ || null;
  }

  function getPublicUrl(storagePath) {
    var sb = getClient();
    if (!sb || !storagePath) return null;
    try {
      var res = sb.storage.from(BUCKET).getPublicUrl(storagePath);
      return (res && res.data && res.data.publicUrl) || null;
    } catch (e) {
      console.warn("[vehiculos-repo] getPublicUrl", e);
      return null;
    }
  }

  // Trae todos los vehículos con sus fotos (ordenadas), para catálogo público
  // y para el listado del admin. Devuelve una Promise<Array>.
  function listar(opts) {
    var sb = getClient();
    if (!sb) return Promise.resolve(null); // null = "sin Supabase", quien llama decide el fallback
    opts = opts || {};
    var query = sb
      .from("vehiculos")
      .select("*, vehiculo_fotos!vehiculo_fotos_vehiculo_id_fkey(id, storage_path, orden)")
      .order("created_at", { ascending: false });

    if (opts.estado) query = query.eq("estado", opts.estado);
    if (opts.tipo) query = query.eq("tipo", opts.tipo);

    return query.then(function (res) {
      if (res.error) throw res.error;
      return (res.data || []).map(normalizar);
    });
  }

  function obtener(id) {
    var sb = getClient();
    if (!sb) return Promise.resolve(null);
    return sb
      .from("vehiculos")
      .select("*, vehiculo_fotos!vehiculo_fotos_vehiculo_id_fkey(id, storage_path, orden)")
      .eq("id", id)
      .single()
      .then(function (res) {
        if (res.error) throw res.error;
        return normalizar(res.data);
      });
  }

  // Marcas y modelos prolijos: "HONDA", "honda" y "Honda" se muestran y se guardan igual.
  var MARCAS = {
    "audi": "Audi", "benelli": "Benelli", "bmw": "BMW", "byd": "BYD", "chery": "Chery",
    "chevrolet": "Chevrolet", "citroen": "Citroën", "citroën": "Citroën", "corven": "Corven",
    "dodge": "Dodge", "ds": "DS", "fiat": "Fiat", "ford": "Ford", "foton": "Foton",
    "gilera": "Gilera", "haval": "Haval", "honda": "Honda", "husqvarna": "Husqvarna",
    "hyundai": "Hyundai", "jeep": "Jeep", "jac": "JAC", "kawasaki": "Kawasaki", "kia": "Kia",
    "ktm": "KTM", "mercedes": "Mercedes-Benz", "mercedes benz": "Mercedes-Benz", "mercedes-benz": "Mercedes-Benz",
    "mini": "MINI", "mitsubishi": "Mitsubishi", "motomel": "Motomel", "nissan": "Nissan",
    "peugeot": "Peugeot", "puma": "Puma", "ram": "RAM", "renault": "Renault", "royal enfield": "Royal Enfield",
    "suzuki": "Suzuki", "toyota": "Toyota", "vw": "Volkswagen", "volkswagen": "Volkswagen",
    "volvo": "Volvo", "yamaha": "Yamaha", "zanella": "Zanella", "bajaj": "Bajaj"
  };
  function limpiarEspacios(t) { return String(t == null ? "" : t).replace(/\s+/g, " ").trim(); }
  function marcaNormal(m) {
    var t = limpiarEspacios(m);
    if (!t) return t;
    var k = t.toLowerCase();
    if (MARCAS[k]) return MARCAS[k];
    if (t.length <= 3) return t.toUpperCase();
    return t.toLowerCase().replace(/(^|[\s-])([a-záéíóúñü])/g, function (x, a, b) { return a + b.toUpperCase(); });
  }
  function modeloNormal(modelo, marca) {
    var t = limpiarEspacios(modelo);
    if (!t) return t;
    var m = limpiarEspacios(marca).toLowerCase();
    if (m && t.toLowerCase().indexOf(m + " ") === 0) t = t.slice(m.length + 1);
    // "BERLINGO FURGON 1.6 HDI" -> "Berlingo Furgon 1.6 HDI" (las siglas cortas y los códigos quedan igual).
    t = t.replace(/(^|\s)([A-ZÁÉÍÓÚÑÜ]{4,})(?=\s|$)/g, function (x, a, w) { return a + w.charAt(0) + w.slice(1).toLowerCase(); });
    return t.charAt(0).toUpperCase() + t.slice(1);
  }
  // Combustible: "NAFTA", "nafta" y "Nafta" son lo mismo; "Nafta gnc" y "Nafta,gas" también.
  function combustibleNormal(c) {
    var t = limpiarEspacios(c);
    if (!t) return t;
    var k = t.toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
    var electrico = /electric/.test(k), nafta = /nafta/.test(k);
    if (/hibrid|hybrid/.test(k) || (electrico && nafta)) return "Híbrido";
    if (electrico) return "Eléctrico";
    if (/diesel|gas\s?oil/.test(k)) return "Diésel";
    if (/gnc|\bgas\b/.test(k)) return "Nafta / GNC";
    if (nafta) return "Nafta";
    return t.charAt(0).toUpperCase() + t.slice(1).toLowerCase();
  }
  function datosProlijos(datos) {
    if (datos && typeof datos === "object") {
      // 0 km cargados y ninguna categoría tildada: es un 0KM, no un usado.
      if (datos.kilometraje === 0 && (!datos.categorias || !datos.categorias.length)) datos.categorias = ["0km"];
      if (datos.combustible) datos.combustible = combustibleNormal(datos.combustible);
      if (datos.marca != null) {
        if (datos.modelo != null) datos.modelo = modeloNormal(datos.modelo, datos.marca);
        datos.marca = marcaNormal(datos.marca);
      }
    }
    return datos;
  }

  // Agrega urls públicas + fotos ordenadas + foto de portada resuelta.
  function normalizar(row) {
    datosProlijos(row);
    var fotos = (row.vehiculo_fotos || [])
      .slice()
      .sort(function (a, b) { return a.orden - b.orden; })
      .map(function (f) {
        return { id: f.id, storage_path: f.storage_path, orden: f.orden, url: getPublicUrl(f.storage_path) };
      });
    var portada = null;
    if (row.foto_portada_id) {
      portada = fotos.filter(function (f) { return f.id === row.foto_portada_id; })[0] || null;
    }
    if (!portada) portada = fotos[0] || null;
    row.fotos = fotos;
    row.fotoPortada = portada;
    row.fotoPortadaUrl = portada ? portada.url : null;
    return row;
  }

  function crear(datos) {
    var sb = getClient();
    if (!sb) return Promise.reject(new Error("Sin conexión a Supabase"));
    return sb.from("vehiculos").insert(datosProlijos(datos)).select().single().then(function (res) {
      if (res.error) throw res.error;
      return res.data;
    });
  }

  function actualizar(id, datos) {
    var sb = getClient();
    if (!sb) return Promise.reject(new Error("Sin conexión a Supabase"));
    return sb.from("vehiculos").update(datosProlijos(datos)).eq("id", id).select().single().then(function (res) {
      if (res.error) throw res.error;
      return res.data;
    });
  }

  // Borra el vehículo, sus fotos del Storage y las filas de vehiculo_fotos
  // (estas últimas caen solas por ON DELETE CASCADE, pero el archivo en
  // Storage hay que borrarlo a mano).
  function eliminar(id) {
    var sb = getClient();
    if (!sb) return Promise.reject(new Error("Sin conexión a Supabase"));
    return sb
      .from("vehiculo_fotos")
      .select("storage_path")
      .eq("vehiculo_id", id)
      .then(function (res) {
        if (res.error) throw res.error;
        var paths = (res.data || []).map(function (f) { return f.storage_path; });
        var borrarStorage = paths.length ? sb.storage.from(BUCKET).remove(paths) : Promise.resolve();
        return Promise.resolve(borrarStorage);
      })
      .then(function () {
        // si tenía video, también se borra de Cloudflare (si falla no frena el borrado)
        return sb.from("vehiculos").select("video_url").eq("id", id).maybeSingle().then(function (r) {
          var url = r && r.data && r.data.video_url;
          if (url && window.VideosAmelio) return window.VideosAmelio.borrar(url);
        }).catch(function () { /* nada */ });
      })
      .then(function () {
        return sb.from("vehiculos").delete().eq("id", id);
      })
      .then(function (res) {
        if (res.error) throw res.error;
        return true;
      });
  }

  // Sube una foto nueva para un vehículo. `file` es un File del input.
  // Achica las fotos antes de subirlas (las del celular pesan 3-5 MB; así quedan en ~250 KB).
  // Lado mayor 1600 px, JPEG calidad 0.82. Si algo falla, sube la original.
  var LADO_MAX = 1600;
  function achicarFoto(file) {
    try {
      if (!file || !/^image\//.test(file.type) || typeof createImageBitmap !== "function") return Promise.resolve(file);
      return createImageBitmap(file, { imageOrientation: "from-image" })
        .then(function (bmp) {
          var esc = Math.min(1, LADO_MAX / Math.max(bmp.width, bmp.height));
          if (esc === 1 && file.size < 600 * 1024) { if (bmp.close) bmp.close(); return file; }
          var c = document.createElement("canvas");
          c.width = Math.round(bmp.width * esc);
          c.height = Math.round(bmp.height * esc);
          var ctx = c.getContext("2d");
          ctx.fillStyle = "#ffffff";
          ctx.fillRect(0, 0, c.width, c.height);
          ctx.drawImage(bmp, 0, 0, c.width, c.height);
          if (bmp.close) bmp.close();
          return new Promise(function (res) {
            c.toBlob(function (blob) {
              c.width = c.height = 0;
              if (!blob || blob.size >= file.size) return res(file);
              var nombre = (file.name || "foto").replace(/\.[^.]+$/, "") + ".jpg";
              res(new File([blob], nombre, { type: "image/jpeg" }));
            }, "image/jpeg", 0.82);
          });
        })
        .catch(function () { return file; });
    } catch (e) {
      return Promise.resolve(file);
    }
  }

  function subirFoto(vehiculoId, file, orden) {
    var sb = getClient();
    if (!sb) return Promise.reject(new Error("Sin conexión a Supabase"));
    var path;
    return achicarFoto(file)
      .then(function (chica) {
        var safeName = chica.name.replace(/[^a-zA-Z0-9.\-_]/g, "-");
        path = vehiculoId + "/" + Date.now() + "-" + Math.random().toString(36).slice(2, 6) + "-" + safeName;
        return sb.storage.from(BUCKET).upload(path, chica, { cacheControl: "31536000", upsert: false, contentType: chica.type || undefined });
      })
      .then(function (res) {
        if (res.error) throw res.error;
        return sb
          .from("vehiculo_fotos")
          .insert({ vehiculo_id: vehiculoId, storage_path: path, orden: orden || 0 })
          .select()
          .single();
      })
      .then(function (res) {
        if (res.error) throw res.error;
        var foto = res.data;
        foto.url = getPublicUrl(foto.storage_path);
        return foto;
      });
  }

  function eliminarFoto(fotoId, storagePath) {
    var sb = getClient();
    if (!sb) return Promise.reject(new Error("Sin conexión a Supabase"));
    return sb.storage
      .from(BUCKET)
      .remove([storagePath])
      .then(function () {
        return sb.from("vehiculo_fotos").delete().eq("id", fotoId);
      })
      .then(function (res) {
        if (res.error) throw res.error;
        return true;
      });
  }

  // orden: [{id, orden}, ...]
  function reordenarFotos(items) {
    var sb = getClient();
    if (!sb) return Promise.reject(new Error("Sin conexión a Supabase"));
    var updates = items.map(function (it) {
      return sb.from("vehiculo_fotos").update({ orden: it.orden }).eq("id", it.id);
    });
    return Promise.all(updates);
  }

  function marcarPortada(vehiculoId, fotoId) {
    return actualizar(vehiculoId, { foto_portada_id: fotoId });
  }

  window.VehiculosRepo = {
    listar: listar,
    obtener: obtener,
    crear: crear,
    actualizar: actualizar,
    eliminar: eliminar,
    subirFoto: subirFoto,
    eliminarFoto: eliminarFoto,
    reordenarFotos: reordenarFotos,
    marcarPortada: marcarPortada,
    getPublicUrl: getPublicUrl,
  };
})();

// ---------------------------------------------------------------------------
// Fotos livianas: pide a Cloudflare una versión achicada (WebP/AVIF) de la foto
// de Supabase. Si Cloudflare no la puede dar, la <img> vuelve sola a la original.
// ---------------------------------------------------------------------------
(function () {
  "use strict";
  var CLAVE = "ao-sin-miniaturas";
  var apagado = false;
  try { apagado = sessionStorage.getItem(CLAVE) === "1"; } catch (e) { /* nada */ }
  var ES_SITIO = /(^|\.)amelioortizautos\.com$/.test(location.hostname);

  function chica(url, ancho) {
    if (!url || apagado || !ES_SITIO) return url;
    if (!/^https:\/\/[a-z0-9]+\.supabase\.co\/storage\/v1\/object\/public\//.test(url)) return url;
    return "/cdn-cgi/image/width=" + (ancho || 800) + ",quality=78,format=auto,fit=scale-down/" + url;
  }

  // Si una miniatura falla, se usa la foto original y no se insiste en esta visita.
  document.addEventListener("error", function (e) {
    var img = e.target;
    if (!img || img.tagName !== "IMG") return;
    var src = img.getAttribute("src") || "";
    var i = src.indexOf("/cdn-cgi/image/");
    if (i === -1) return;
    var orig = src.slice(src.indexOf("/", i + 15) + 1);
    if (!/^https:/.test(orig)) return;
    apagado = true;
    try { sessionStorage.setItem(CLAVE, "1"); } catch (err) { /* nada */ }
    img.src = orig;
  }, true);

  window.AOFoto = { chica: chica };
})();
