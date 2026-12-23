(function () {
  "use strict";

  // Kilómetros: se escriben con o sin puntos (85.000 o 85000) y se guardan como número entero.
  function leerKm(texto) {
    var solo = String(texto || "").replace(/[^0-9]/g, "");
    return solo === "" ? null : Number(solo);
  }
  function formatearKm(n) {
    return n == null || n === "" ? "" : Number(n).toLocaleString("es-AR", { maximumFractionDigits: 0 });
  }
  document.addEventListener("input", function (e) {
    if (!e.target || e.target.id !== "f-km") return;
    var n = leerKm(e.target.value);
    e.target.value = n == null ? "" : formatearKm(n);
  });
  var $ = Admin.$, $$ = Admin.$$, safe = Admin.safe;
  var vehiculoId = new URLSearchParams(window.location.search).get("id");
  var fotosActuales = []; // fotos ya subidas (modo edición)
  var fotoPortadaId = null;
  // Fotos elegidas que todavía no se subieron.
  // {id, original, procesada, estado: "procesando"|"listo"|"error", usarOriginal, urlOriginal, urlProcesada, orden}
  var pendientes = [];
  var pendientesSeq = 0;
  var cola = [];
  var procesandoCola = false;

  function archivoFinal(p) {
    return p.procesada && !p.usarOriginal ? p.procesada : p.original;
  }
  function urlVista(p) {
    return p.urlProcesada && !p.usarOriginal ? p.urlProcesada : p.urlOriginal;
  }
  function hayProcesando() {
    return pendientes.some(function (p) { return p.estado === "procesando"; });
  }
  function mostrarEstado(texto) {
    var el = $("#fondo-estado");
    if (!el) return;
    el.textContent = texto || "";
    el.classList.toggle("hidden", !texto);
  }

  function llenarForm(v) {
    $("#f-tipo").value = v.tipo;
    $("#f-estado").value = v.estado;
    $("#f-marca").value = v.marca;
    $("#f-modelo").value = v.modelo;
    $("#f-anio").value = v.anio;
    $("#f-km").value = v.kilometraje != null ? formatearKm(v.kilometraje) : "";
    $("#f-precio").value = v.precio != null ? v.precio : "";
    $("#f-moneda").value = v.moneda || "ARS";
    var comb = $("#f-combustible");
    comb.value = v.combustible || "";
    // Si el auto tenía un valor que no está en la lista, se agrega para no perderlo.
    if (v.combustible && comb.value !== v.combustible) { comb.add(new Option(v.combustible)); comb.value = v.combustible; }
    $("#f-transmision").value = v.transmision || "";
    $("#f-descripcion").value = v.descripcion || "";
    var cats = v.categorias || [];
    $$("#f-categorias input[type=checkbox]").forEach(function (cb) { cb.checked = cats.indexOf(cb.value) !== -1; });
    fotosActuales = v.fotos || [];
    fotoPortadaId = v.foto_portada_id;
    renderFotos();
    videoUrl = v.video_url || null;
    videoInicial = videoUrl;
    renderVideo();
  }

  function leerForm() {
    var cats = $$("#f-categorias input[type=checkbox]").filter(function (cb) { return cb.checked; }).map(function (cb) { return cb.value; });
    var datos = {
      tipo: $("#f-tipo").value,
      estado: $("#f-estado").value,
      marca: $("#f-marca").value.trim(),
      modelo: $("#f-modelo").value.trim(),
      anio: Number($("#f-anio").value),
      kilometraje: leerKm($("#f-km").value),
      precio: $("#f-precio").value === "" ? null : Number($("#f-precio").value),
      moneda: $("#f-moneda").value,
      combustible: $("#f-combustible").value.trim() || null,
      transmision: $("#f-transmision").value.trim() || null,
      descripcion: $("#f-descripcion").value.trim() || null,
      categorias: cats,
    };
    // solo se manda si se usó el video (así sigue andando aunque la columna todavía no exista)
    if (videoUrl || videoInicial) datos.video_url = videoUrl;
    return datos;
  }

  // ---------- Video ----------
  var videoUrl = null;
  var videoInicial = null;
  var subiendoVideo = false;

  function renderVideo() {
    var tiene = !!videoUrl;
    $("#video-actual").classList.toggle("hidden", !tiene);
    $("#video-elegir").classList.toggle("hidden", tiene || subiendoVideo);
    var prev = $("#video-preview");
    if (tiene && prev.getAttribute("src") !== videoUrl) prev.setAttribute("src", videoUrl);
    if (!tiene) prev.removeAttribute("src");
  }

  function guardarVideoEnBase() {
    // Si el auto ya existe, se guarda en el momento (no hace falta tocar "Guardar").
    if (!vehiculoId) return Promise.resolve();
    return VehiculosRepo.actualizar(vehiculoId, { video_url: videoUrl });
  }

  function elegirVideo(file) {
    if (!window.VideosAmelio) { alert("No se pudo cargar el módulo de videos. Recargá la página."); return; }
    subiendoVideo = true;
    renderVideo();
    $("#video-progreso").classList.remove("hidden");
    $("#video-barra").style.width = "0%";
    $("#video-estado").textContent = "Subiendo video… 0%";
    var anterior = videoUrl;
    VideosAmelio.subir(file, function (pct) {
      $("#video-barra").style.width = pct + "%";
      $("#video-estado").textContent = pct < 100 ? "Subiendo video… " + pct + "%" : "Terminando…";
    })
      .then(function (url) {
        videoUrl = url;
        return guardarVideoEnBase().then(function () {
          if (anterior && anterior !== url) VideosAmelio.borrar(anterior);
        });
      })
      .then(function () {
        $("#video-estado").textContent = "Video subido ✔";
        setTimeout(function () { $("#video-progreso").classList.add("hidden"); }, 2500);
      })
      .catch(function (e) {
        $("#video-estado").textContent = "";
        $("#video-progreso").classList.add("hidden");
        alert(e.message || "No se pudo subir el video.");
      })
      .then(function () {
        subiendoVideo = false;
        renderVideo();
      });
  }

  function quitarVideo() {
    if (!videoUrl || !confirm("¿Quitar el video de este auto?")) return;
    var anterior = videoUrl;
    videoUrl = null;
    guardarVideoEnBase()
      .then(function () { VideosAmelio.borrar(anterior); renderVideo(); })
      .catch(function (e) { videoUrl = anterior; renderVideo(); alert("No se pudo quitar: " + (e.message || e)); });
  }

  function renderFotos() {
    if (vehiculoId) {
      renderFotosPersistidas();
      renderFotosPendientes($("#nuevas-grid"), false);
      $("#nuevas-wrap").classList.toggle("hidden", !pendientes.length);
      var b = $("#btn-subir-nuevas");
      b.disabled = hayProcesando();
      b.textContent = hayProcesando() ? "Esperá, preparando fotos…" : "Subir " + pendientes.length + " foto(s)";
    } else {
      renderFotosPendientes($("#fotos-grid"), true);
    }
  }

  function renderFotosPersistidas() {
    var grid = $("#fotos-grid");
    var ordenadas = fotosActuales.slice().sort(function (a, b) { return a.orden - b.orden; });
    grid.innerHTML = ordenadas.map(function (f, i) {
      var esPortada = f.id === fotoPortadaId || (!fotoPortadaId && i === 0);
      return (
        '<div class="relative overflow-hidden rounded-lg border ' + (esPortada ? "border-orange-400 ring-2 ring-orange-300" : "border-slate-200") + '">' +
        '<img src="' + f.url + '" alt="" class="h-28 w-full object-cover" />' +
        (esPortada ? '<span class="absolute left-1.5 top-1.5 rounded-full bg-orange-500 px-2 py-0.5 text-[10px] font-bold text-white">★ Portada</span>' : "") +
        '<div class="flex items-center justify-between gap-1 bg-white p-1.5">' +
        '<button type="button" class="btn-mover rounded p-1 text-slate-500 hover:bg-slate-100" data-id="' + f.id + '" data-dir="-1" title="Mover antes"><i data-lucide="arrow-left" class="h-3.5 w-3.5"></i></button>' +
        (esPortada ? "" : '<button type="button" class="btn-portada rounded px-1.5 py-1 text-[11px] font-medium text-orange-600 hover:bg-orange-50" data-id="' + f.id + '">Portada</button>') +
        '<button type="button" class="btn-mover rounded p-1 text-slate-500 hover:bg-slate-100" data-id="' + f.id + '" data-dir="1" title="Mover después"><i data-lucide="arrow-right" class="h-3.5 w-3.5"></i></button>' +
        '<button type="button" class="btn-eliminar-foto rounded p-1 text-red-500 hover:bg-red-50" data-id="' + f.id + '" data-path="' + f.storage_path + '" title="Eliminar"><i data-lucide="trash-2" class="h-3.5 w-3.5"></i></button>' +
        "</div></div>"
      );
    }).join("");

    $$(".btn-mover", grid).forEach(function (btn) {
      btn.addEventListener("click", function () { moverFoto(btn.dataset.id, Number(btn.dataset.dir)); });
    });
    $$(".btn-portada", grid).forEach(function (btn) {
      btn.addEventListener("click", function () { marcarPortada(btn.dataset.id); });
    });
    $$(".btn-eliminar-foto", grid).forEach(function (btn) {
      btn.addEventListener("click", function () { eliminarFoto(btn.dataset.id, btn.dataset.path); });
    });
    if (window.lucide) window.lucide.createIcons();
  }

  function renderFotosPendientes(grid, marcarPortadaPrimera) {
    var ordenadas = pendientes.slice().sort(function (a, b) { return a.orden - b.orden; });
    grid.innerHTML = ordenadas.map(function (p, i) {
      var esPortada = marcarPortadaPrimera && i === 0;
      var aviso = "";
      if (p.estado === "procesando") {
        aviso = '<div class="absolute inset-0 flex items-center justify-center bg-slate-900/55 text-xs font-semibold text-white">Poniendo fondo…</div>';
      }
      var cambio = "";
      if (p.estado === "listo" && p.procesada) {
        cambio = '<button type="button" class="btn-version-p block w-full border-t border-slate-100 bg-slate-50 py-1 text-[11px] font-semibold text-orange-600 hover:bg-orange-50" data-id="' + p.id + '">' +
          (p.usarOriginal ? "Usar fondo Amelio" : "Usar original") + "</button>";
      } else if (p.estado === "error") {
        var textoMotivo = p.motivo === "detalle" ? "Foto de detalle: va original"
          : p.motivo === "recorte" ? "No se recortó bien: va original"
          : "No se pudo poner el fondo: va original";
        cambio = '<p class="border-t border-slate-100 bg-amber-50 px-1.5 py-1 text-[10px] leading-tight text-amber-700">' + textoMotivo + "</p>";
      }
      return (
        '<div class="relative overflow-hidden rounded-lg border ' + (esPortada ? "border-orange-400 ring-2 ring-orange-300" : "border-slate-200") + '">' +
        '<div class="relative"><img src="' + urlVista(p) + '" alt="" class="h-28 w-full object-cover" />' + aviso + "</div>" +
        (esPortada ? '<span class="absolute left-1.5 top-1.5 rounded-full bg-orange-500 px-2 py-0.5 text-[10px] font-bold text-white">★ Portada</span>' : "") +
        cambio +
        '<div class="flex items-center justify-between gap-1 bg-white p-1.5">' +
        '<button type="button" class="btn-mover-p rounded p-1 text-slate-500 hover:bg-slate-100" data-id="' + p.id + '" data-dir="-1" title="Mover antes"><i data-lucide="arrow-left" class="h-3.5 w-3.5"></i></button>' +
        '<span class="text-[10px] text-slate-400">Pendiente</span>' +
        '<button type="button" class="btn-mover-p rounded p-1 text-slate-500 hover:bg-slate-100" data-id="' + p.id + '" data-dir="1" title="Mover después"><i data-lucide="arrow-right" class="h-3.5 w-3.5"></i></button>' +
        '<button type="button" class="btn-quitar-p rounded p-1 text-red-500 hover:bg-red-50" data-id="' + p.id + '" title="Quitar"><i data-lucide="x" class="h-3.5 w-3.5"></i></button>' +
        "</div></div>"
      );
    }).join("");

    $$(".btn-mover-p", grid).forEach(function (btn) {
      btn.addEventListener("click", function () { moverPendiente(btn.dataset.id, Number(btn.dataset.dir)); });
    });
    $$(".btn-quitar-p", grid).forEach(function (btn) {
      btn.addEventListener("click", function () { quitarPendiente(btn.dataset.id); });
    });
    $$(".btn-version-p", grid).forEach(function (btn) {
      btn.addEventListener("click", function () {
        var p = pendientes.filter(function (x) { return x.id === btn.dataset.id; })[0];
        if (p) { p.usarOriginal = !p.usarOriginal; renderFotos(); }
      });
    });
    if (window.lucide) window.lucide.createIcons();
  }

  function moverFoto(id, dir) {
    var ordenadas = fotosActuales.slice().sort(function (a, b) { return a.orden - b.orden; });
    var idx = ordenadas.findIndex(function (f) { return f.id === id; });
    var swapIdx = idx + dir;
    if (swapIdx < 0 || swapIdx >= ordenadas.length) return;
    var tmp = ordenadas[idx].orden;
    ordenadas[idx].orden = ordenadas[swapIdx].orden;
    ordenadas[swapIdx].orden = tmp;
    fotosActuales = ordenadas;
    renderFotos();
    VehiculosRepo.reordenarFotos(ordenadas.map(function (f) { return { id: f.id, orden: f.orden }; })).catch(function (e) {
      alert("No se pudo reordenar: " + (e.message || e));
    });
  }

  function marcarPortada(id) {
    fotoPortadaId = id;
    renderFotos();
    VehiculosRepo.marcarPortada(vehiculoId, id).catch(function (e) {
      alert("No se pudo marcar la portada: " + (e.message || e));
    });
  }

  function eliminarFoto(id, path) {
    if (!window.confirm("¿Eliminar esta foto?")) return;
    VehiculosRepo.eliminarFoto(id, path)
      .then(function () {
        fotosActuales = fotosActuales.filter(function (f) { return f.id !== id; });
        if (fotoPortadaId === id) fotoPortadaId = null;
        renderFotos();
      })
      .catch(function (e) { alert("No se pudo eliminar la foto: " + (e.message || e)); });
  }

  function moverPendiente(id, dir) {
    var ordenadas = pendientes.slice().sort(function (a, b) { return a.orden - b.orden; });
    var idx = ordenadas.findIndex(function (p) { return p.id === id; });
    var swapIdx = idx + dir;
    if (swapIdx < 0 || swapIdx >= ordenadas.length) return;
    var tmp = ordenadas[idx].orden;
    ordenadas[idx].orden = ordenadas[swapIdx].orden;
    ordenadas[swapIdx].orden = tmp;
    pendientes = ordenadas;
    renderFotos();
  }

  function liberar(p) {
    if (p.urlOriginal) URL.revokeObjectURL(p.urlOriginal);
    if (p.urlProcesada) URL.revokeObjectURL(p.urlProcesada);
  }

  function quitarPendiente(id) {
    var p = pendientes.filter(function (p) { return p.id === id; })[0];
    if (p) { p.quitada = true; liberar(p); }
    pendientes = pendientes.filter(function (p) { return p.id !== id; });
    renderFotos();
  }

  function agregarPendientes(files) {
    var conFondo = $("#f-fondo-amelio").checked && !!window.FondoAmelio;
    var base = pendientes.length ? Math.max.apply(null, pendientes.map(function (p) { return p.orden; })) + 1 : 0;
    Array.prototype.forEach.call(files, function (file, i) {
      pendientesSeq += 1;
      var p = {
        id: "p" + pendientesSeq, original: file, procesada: null, usarOriginal: false,
        estado: conFondo ? "procesando" : "listo",
        urlOriginal: URL.createObjectURL(file), urlProcesada: null, orden: base + i,
      };
      pendientes.push(p);
      if (conFondo) cola.push(p);
    });
    renderFotos();
    procesarCola();
  }

  // Pone el fondo Amelio de a una foto por vez (así no se traba el navegador).
  async function procesarCola() {
    if (procesandoCola) return;
    procesandoCola = true;
    var hechas = 0;
    while (cola.length) {
      var p = cola.shift();
      if (p.quitada) continue;
      hechas += 1;
      try { localStorage.setItem("ao-fondo-en-curso", String(Date.now())); } catch (err) { /* nada */ }
      try {
        var totalAhora = hechas + cola.length;
        p.procesada = await window.FondoAmelio.procesar(p.original, function (txt) {
          mostrarEstado("Foto " + hechas + " de " + totalAhora + ": " + txt);
        });
        p.urlProcesada = URL.createObjectURL(p.procesada);
        p.estado = "listo";
      } catch (e) {
        console.warn("[fondo-amelio]", e);
        p.estado = "error";
        p.motivo = e && e.motivo ? e.motivo : "falla";
      }
      try { localStorage.removeItem("ao-fondo-en-curso"); } catch (err) { /* nada */ }
      renderFotos();
    }
    procesandoCola = false;
    mostrarEstado("");
    renderFotos();
  }

  function subirNuevas() {
    if (!pendientes.length || hayProcesando()) return;
    var btn = $("#btn-subir-nuevas");
    btn.disabled = true;
    btn.textContent = "Subiendo…";
    var siguienteOrden = fotosActuales.length ? Math.max.apply(null, fotosActuales.map(function (f) { return f.orden; })) + 1 : 0;
    var ordenadas = pendientes.slice().sort(function (a, b) { return a.orden - b.orden; });
    var promesas = ordenadas.map(function (p, i) {
      return VehiculosRepo.subirFoto(vehiculoId, archivoFinal(p), siguienteOrden + i);
    });
    Promise.all(promesas)
      .then(function (nuevas) {
        fotosActuales = fotosActuales.concat(nuevas);
        ordenadas.forEach(liberar);
        pendientes = [];
        renderFotos();
      })
      .catch(function (e) {
        alert("No se pudieron subir todas las fotos: " + (e.message || e));
        renderFotos();
      });
  }

  function guardar(e) {
    e.preventDefault();
    var btn = $("#submit-btn");
    btn.disabled = true;
    btn.textContent = "Guardando…";
    var datos = leerForm();

    if (vehiculoId) {
      VehiculosRepo.actualizar(vehiculoId, datos)
        .then(function () {
          btn.disabled = false;
          btn.textContent = "Guardar";
          var feedback = $("#save-feedback");
          feedback.textContent = "¡Guardado!";
          feedback.classList.remove("hidden");
          setTimeout(function () { feedback.classList.add("hidden"); }, 2500);
        })
        .catch(function (err) {
          btn.disabled = false;
          btn.textContent = "Guardar";
          alert("No se pudo guardar: " + (err.message || err));
        });
      return;
    }

    if (subiendoVideo) {
      btn.disabled = false;
      btn.textContent = "Guardar";
      alert("Esperá a que termine de subir el video.");
      return;
    }
    if (hayProcesando()) {
      btn.disabled = false;
      btn.textContent = "Guardar";
      alert("Esperá unos segundos: todavía se están preparando las fotos con el fondo Amelio.");
      return;
    }

    VehiculosRepo.crear(datos)
      .then(function (fila) {
        if (!pendientes.length) {
          window.location.href = "admin-index.html?guardado=" + encodeURIComponent(((datos.marca || "") + " " + (datos.modelo || "")).trim());
          return;
        }
        btn.textContent = "Subiendo fotos…";
        var ordenadas = pendientes.slice().sort(function (a, b) { return a.orden - b.orden; });
        var promesas = ordenadas.map(function (p, i) { return VehiculosRepo.subirFoto(fila.id, archivoFinal(p), i); });
        return Promise.all(promesas)
          .then(function () {
            window.location.href = "admin-index.html?guardado=" + encodeURIComponent(((datos.marca || "") + " " + (datos.modelo || "")).trim());
          })
          .catch(function (err) {
            alert('El vehículo se guardó, pero hubo un problema subiendo alguna foto: ' + (err.message || err) + ". Podés reintentar desde la edición.");
            window.location.href = "admin-index.html?guardado=" + encodeURIComponent(((datos.marca || "") + " " + (datos.modelo || "")).trim());
          });
      })
      .catch(function (err) {
        btn.disabled = false;
        btn.textContent = "Guardar";
        alert("No se pudo guardar: " + (err.message || err));
      });
  }

  function cargarSiExiste() {
    if (!vehiculoId) return;
    $("#page-title").textContent = "Editar vehículo";
    VehiculosRepo.obtener(vehiculoId)
      .then(function (v) {
        if (!v) { alert("No se encontró el vehículo."); window.location.href = "admin-index.html"; return; }
        llenarForm(v);
        $("#page-title").textContent = "Editando: " + [v.marca, v.modelo, v.anio].filter(Boolean).join(" ");
      })
      .catch(function (e) { alert("No se pudo cargar el vehículo: " + (e.message || e)); });
  }

  function boot() {
    Admin.requireAuth(function () {
      safe(Admin.initLogout, "initLogout");
      safe(cargarSiExiste, "cargarSiExiste");
      $("#vehiculo-form").addEventListener("submit", function (e) { safe(function () { guardar(e); }, "guardar"); });
      var toggle = $("#f-fondo-amelio");
      try { if (localStorage.getItem("ao-fondo-amelio") === "0") toggle.checked = false; } catch (err) { /* nada */ }
      // Si la página se recargó a mitad de poner un fondo, el dispositivo se quedó sin memoria:
      // apagamos la opción en este dispositivo para que no se vuelvan a perder fotos.
      try {
        var enCurso = Number(localStorage.getItem("ao-fondo-en-curso") || 0);
        if (enCurso) {
          localStorage.removeItem("ao-fondo-en-curso");
          if (Date.now() - enCurso < 15 * 60 * 1000) {
            toggle.checked = false;
            localStorage.setItem("ao-fondo-amelio", "0");
            mostrarEstado("Este dispositivo se quedó sin memoria al poner el fondo Amelio, así que lo desactivé acá: las fotos se van a subir originales. Podés volver a tildarlo para probar de nuevo, o usarlo desde la compu.");
          }
        }
      } catch (err) { /* nada */ }
      if (!window.FondoAmelio) { toggle.checked = false; toggle.disabled = true; }
      toggle.addEventListener("change", function () {
        try { localStorage.setItem("ao-fondo-amelio", toggle.checked ? "1" : "0"); } catch (err) { /* nada */ }
      });
      $("#btn-subir-nuevas").addEventListener("click", function () { safe(subirNuevas, "subirNuevas"); });
      $("#f-video-input").addEventListener("change", function (e) {
        var file = e.target.files && e.target.files[0];
        e.target.value = "";
        if (file) safe(function () { elegirVideo(file); }, "elegirVideo");
      });
      $("#btn-quitar-video").addEventListener("click", function () { safe(quitarVideo, "quitarVideo"); });
      $("#f-fotos-input").addEventListener("change", function (e) {
        if (!e.target.files.length) return;
        agregarPendientes(e.target.files);
        e.target.value = "";
      });
      if (window.lucide) window.lucide.createIcons();
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", function () { safe(boot, "boot"); });
  } else {
    safe(boot, "boot");
  }
})();
