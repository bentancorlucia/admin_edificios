import jsPDF from "jspdf"

// Constancia de estado de deuda ("libre de deuda") de una unidad, para presentar
// cuando se realiza una transacción (compraventa, alquiler, etc.).

// Día del mes en que vencen los cargos (gastos comunes, fondo de reserva, otros).
// Un cargo vence el día DIA_VENCIMIENTO del mes al que corresponde; desde el día
// siguiente se considera deuda vencida.
export const DIA_VENCIMIENTO = 15

export type CreditoPendienteConstancia = {
  fecha: string
  categoria: string | null
  pendiente: number
}

export type PerfilConstancia = {
  tipoOcupacion: "PROPIETARIO" | "INQUILINO"
  archivado: boolean
  nombre: string | null
  celular: string | null
  email: string | null
  cuotaMensual: number
  saldo: number // > 0 deuda, < 0 a favor
  creditosPendientes: CreditoPendienteConstancia[]
}

export type MovimientoConstancia = {
  fecha: string
  createdAt: string
  tipo: string // VENTA_CREDITO (débito / cargo) | RECIBO_PAGO (crédito / pago)
  categoria: string | null
  descripcion: string | null
  monto: number
  perfil: "PROPIETARIO" | "INQUILINO"
}

export type ConstanciaDeudaData = {
  numero: string
  piso: number | null
  perfiles: PerfilConstancia[]
  movimientos: MovimientoConstancia[] // todos los cargos y pagos de los perfiles incluidos
  fechaEmision: Date
}

const MOVIMIENTOS_POR_TIPO = 4
const EPS = 0.005

const colors = {
  primary: [45, 55, 72] as [number, number, number],      // slate-700
  secondary: [100, 116, 139] as [number, number, number], // slate-500
  muted: [148, 163, 184] as [number, number, number],     // slate-400
  light: [226, 232, 240] as [number, number, number],     // slate-200
  background: [248, 250, 252] as [number, number, number],// slate-50
  white: [255, 255, 255] as [number, number, number],
  positive: [22, 163, 74] as [number, number, number],    // green-600
  negative: [220, 38, 38] as [number, number, number],    // red-600
  blue: [37, 99, 235] as [number, number, number],        // blue-600
  purple: [147, 51, 234] as [number, number, number],     // purple-600
}

const fmt = (n: number) =>
  `$${n.toLocaleString("es-CO", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`

// Las fechas "YYYY-MM-DD" se interpretan como fecha calendario (sin corrimiento
// de zona horaria); los timestamps ISO se interpretan en hora local.
function parseFecha(fecha: string): Date {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(fecha)
  if (m) return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]))
  return new Date(fecha)
}

const ddmmyyyy = (d: Date) =>
  `${String(d.getDate()).padStart(2, "0")}/${String(d.getMonth() + 1).padStart(2, "0")}/${d.getFullYear()}`

const mesLabel = (d: Date) => d.toLocaleDateString("es-ES", { month: "long", year: "numeric" })

// Vencimiento de un cargo: día DIA_VENCIMIENTO del mes del cargo, al final del día.
function vencimientoDe(fecha: string): Date {
  const f = parseFecha(fecha)
  return new Date(f.getFullYear(), f.getMonth(), DIA_VENCIMIENTO, 23, 59, 59, 999)
}

const categoriaLabels: Record<string, string> = {
  GASTOS_COMUNES: "Gastos Comunes",
  FONDO_RESERVA: "Fondo de Reserva",
  OTROS_GASTOS: "Otros Gastos",
}
const ordenCategoria = (c: string | null) =>
  c === "GASTOS_COMUNES" ? 0 : c === "FONDO_RESERVA" ? 1 : c === "OTROS_GASTOS" ? 2 : 3

function perfilLabel(p: { tipoOcupacion: "PROPIETARIO" | "INQUILINO"; archivado?: boolean }) {
  const base = p.tipoOcupacion === "PROPIETARIO" ? "Propietario" : "Inquilino"
  return p.archivado ? `${base} anterior` : base
}

type AVencer = { vencimiento: Date; monto: number }

// Separa lo pendiente de un perfil en deuda vencida (por concepto) y cargos a vencer
// (agrupados por fecha de vencimiento).
function clasificarDeuda(creditos: CreditoPendienteConstancia[], hoy: Date) {
  const vencido = { gastosComunes: 0, fondoReserva: 0, otrosGastos: 0, total: 0 }
  const aVencer = new Map<number, AVencer>()
  for (const c of creditos) {
    if (c.pendiente <= EPS) continue
    const venc = vencimientoDe(c.fecha)
    if (hoy > venc) {
      if (c.categoria === "GASTOS_COMUNES") vencido.gastosComunes += c.pendiente
      else if (c.categoria === "FONDO_RESERVA") vencido.fondoReserva += c.pendiente
      else vencido.otrosGastos += c.pendiente
      vencido.total += c.pendiente
    } else {
      const key = venc.getTime()
      const prev = aVencer.get(key)
      if (prev) prev.monto += c.pendiente
      else aVencer.set(key, { vencimiento: venc, monto: c.pendiente })
    }
  }
  return {
    vencido,
    aVencer: Array.from(aVencer.values()).sort((a, b) => a.vencimiento.getTime() - b.vencimiento.getTime()),
  }
}

// "diciembre de 2026 (vence el 15/12/2026)" — para uno o varios vencimientos
function describirAVencer(items: AVencer[]): string {
  return items.map((i) => `${mesLabel(i.vencimiento)} (vence el ${ddmmyyyy(i.vencimiento)})`).join(", ")
}

export function generateConstanciaDeudaPDF(data: ConstanciaDeudaData) {
  const doc = new jsPDF()
  const pageWidth = doc.internal.pageSize.getWidth()
  const pageHeight = doc.internal.pageSize.getHeight()
  const margin = 20
  const contentWidth = pageWidth - margin * 2
  const hoy = data.fechaEmision

  const perfiles = data.perfiles.map((p) => ({ ...p, ...clasificarDeuda(p.creditosPendientes, hoy) }))
  const vencidoTotal = perfiles.reduce((s, p) => s + p.vencido.total, 0)
  const aFavorTotal = perfiles.reduce((s, p) => s + Math.max(0, -p.saldo), 0)
  const aVencerUnidad = new Map<number, AVencer>()
  for (const p of perfiles) {
    for (const i of p.aVencer) {
      const prev = aVencerUnidad.get(i.vencimiento.getTime())
      if (prev) prev.monto += i.monto
      else aVencerUnidad.set(i.vencimiento.getTime(), { ...i })
    }
  }
  const aVencerItems = Array.from(aVencerUnidad.values()).sort((a, b) => a.vencimiento.getTime() - b.vencimiento.getTime())
  const aVencerTotal = aVencerItems.reduce((s, i) => s + i.monto, 0)
  const libre = vencidoTotal <= EPS

  const fechaEmisionTexto = hoy.toLocaleDateString("es-ES", { day: "2-digit", month: "long", year: "numeric" })
  const horaEmisionTexto = hoy.toLocaleTimeString("es-ES", { hour: "2-digit", minute: "2-digit" })

  // ── Encabezado (mismo estilo que los informes mensuales y el cierre) ──
  doc.setFillColor(...colors.blue)
  doc.rect(0, 0, pageWidth, 28, "F")
  doc.setTextColor(...colors.white)
  doc.setFontSize(16)
  doc.setFont("helvetica", "bold")
  doc.text("Edificio Constituyente II", margin, 12)
  doc.setFontSize(10)
  doc.setFont("helvetica", "normal")
  doc.text("Constituyente 2015 - Montevideo", margin, 20)
  doc.setFontSize(12)
  doc.setFont("helvetica", "bold")
  doc.text("Constancia de Estado de Deuda", pageWidth - margin, 12, { align: "right" })
  doc.setFontSize(10)
  doc.setFont("helvetica", "normal")
  doc.text(
    `Apto ${data.numero}${data.piso != null ? ` · Piso ${data.piso}` : ""}`,
    pageWidth - margin, 20, { align: "right" }
  )

  // Fecha de emisión
  doc.setFontSize(9)
  doc.setTextColor(...colors.secondary)
  doc.text("Emitida el ", margin, 36)
  doc.setFont("helvetica", "bold")
  doc.setTextColor(...colors.primary)
  doc.text(`${fechaEmisionTexto} a las ${horaEmisionTexto}`, margin + doc.getTextWidth("Emitida el "), 36)

  let y = 41

  // ── Resultado ──
  const bg = libre ? [220, 252, 231] : [254, 226, 226]
  const fg = libre ? [21, 128, 61] : [153, 27, 27]
  doc.setFillColor(bg[0], bg[1], bg[2])
  doc.roundedRect(margin, y, contentWidth, 22, 2, 2, "F")
  doc.setTextColor(fg[0], fg[1], fg[2])
  doc.setFont("helvetica", "bold")
  doc.setFontSize(16)
  doc.text(libre ? "LIBRE DE DEUDA" : "REGISTRA DEUDA VENCIDA", margin + 6, y + 10)
  doc.setFontSize(9)
  doc.setFont("helvetica", "normal")
  let subtitulo: string
  if (!libre) subtitulo = "Deuda vencida de la unidad a la fecha"
  else if (aVencerTotal > EPS) subtitulo = `Sin deuda vencida · Cuota a vencer: ${fmt(aVencerTotal)}`
  else if (aFavorTotal > EPS) subtitulo = `Cuenta al día · Saldo a favor: ${fmt(aFavorTotal)}`
  else subtitulo = "Cuenta al día"
  doc.text(subtitulo, margin + 6, y + 17)
  doc.setFontSize(9)
  doc.text("Deuda vencida", pageWidth - margin - 6, y + 7, { align: "right" })
  doc.setFontSize(16)
  doc.setFont("helvetica", "bold")
  doc.text(fmt(vencidoTotal), pageWidth - margin - 6, y + 15, { align: "right" })
  y += 30

  // ── Texto de la constancia ──
  doc.setFontSize(9.5)
  doc.setFont("helvetica", "normal")
  doc.setTextColor(...colors.primary)
  let texto = libre
    ? `La Administración del Edificio Constituyente II deja constancia de que, a la fecha de emisión, la unidad Apto ${data.numero} NO registra deudas vencidas por concepto de gastos comunes, fondo de reserva u otros gastos.`
    : `La Administración del Edificio Constituyente II deja constancia de que, a la fecha de emisión, la unidad Apto ${data.numero} registra una deuda vencida de ${fmt(vencidoTotal)} por concepto de gastos comunes, fondo de reserva y/u otros gastos, según el detalle que sigue.`
  if (aVencerTotal > EPS) {
    texto += ` Se encuentran pendientes, aún no vencidos, cargos por ${fmt(aVencerTotal)} correspondientes a ${describirAVencer(aVencerItems)}.`
  }
  const lineas = doc.splitTextToSize(texto, contentWidth)
  doc.text(lineas, margin, y)
  y += lineas.length * 4.6 + 5

  const sectionTitle = (t: string) => {
    doc.setFontSize(8)
    doc.setFont("helvetica", "bold")
    doc.setTextColor(...colors.secondary)
    doc.text(t, margin, y)
    y += 2
    doc.setDrawColor(...colors.light)
    doc.setLineWidth(0.3)
    doc.line(margin, y, pageWidth - margin, y)
    y += 5.5
  }

  // ── Titulares y deuda ──
  sectionTitle("TITULARES Y DEUDA")
  const xDet = margin + 38
  for (const p of perfiles) {
    doc.setFontSize(10)
    doc.setFont("helvetica", "bold")
    doc.setTextColor(...(p.tipoOcupacion === "PROPIETARIO" ? colors.blue : colors.purple))
    doc.text(perfilLabel(p), margin, y)
    doc.setTextColor(...colors.primary)
    const nombre = p.nombre || "Sin registrar"
    doc.text(nombre, xDet, y)

    // Contacto en la misma línea que el nombre: "Cel. xxxx   Mail xxxx"
    let xContacto = xDet + doc.getTextWidth(nombre) + 6
    doc.setFontSize(9)
    const datoContacto = (label: string, valor: string | null) => {
      if (!valor) return
      doc.setFont("helvetica", "normal")
      doc.setTextColor(...colors.secondary)
      doc.text(label, xContacto, y)
      xContacto += doc.getTextWidth(label) + 1.5
      doc.setTextColor(...colors.primary)
      doc.text(valor, xContacto, y)
      xContacto += doc.getTextWidth(valor) + 6
    }
    datoContacto("Cel.", p.celular)
    datoContacto("Mail", p.email)
    y += 4.5

    doc.setFontSize(8.5)
    doc.setFont("helvetica", "normal")
    doc.setTextColor(...colors.secondary)
    doc.text(`Cuota mensual: ${fmt(p.cuotaMensual)}`, xDet, y)
    y += 5.5

    // El desglose por concepto solo se muestra cuando hay deuda vencida
    doc.setFontSize(9)
    if (p.vencido.total > EPS) {
      const filas: [string, number][] = [
        ["Gastos Comunes vencidos", p.vencido.gastosComunes],
        ["Fondo de Reserva vencido", p.vencido.fondoReserva],
      ]
      if (p.vencido.otrosGastos > EPS) filas.push(["Otros Gastos vencidos", p.vencido.otrosGastos])
      for (const [label, monto] of filas) {
        doc.setTextColor(...colors.secondary)
        doc.text(label, xDet, y)
        doc.setTextColor(...colors.primary)
        doc.text(fmt(monto), pageWidth - margin, y, { align: "right" })
        y += 4.8
      }
      doc.setDrawColor(...colors.light)
      doc.line(xDet, y - 2.2, pageWidth - margin, y - 2.2)
      y += 1.8
    }
    const vFg = p.vencido.total > EPS ? [153, 27, 27] : [21, 128, 61]
    doc.setFont("helvetica", "bold")
    doc.setTextColor(vFg[0], vFg[1], vFg[2])
    doc.text("Deuda vencida", xDet, y)
    doc.text(fmt(p.vencido.total), pageWidth - margin, y, { align: "right" })
    y += 5
    doc.setFont("helvetica", "normal")
    doc.setTextColor(...colors.secondary)
    for (const i of p.aVencer) {
      doc.text(`A vencer el ${ddmmyyyy(i.vencimiento)} (${mesLabel(i.vencimiento)})`, xDet, y)
      doc.text(fmt(i.monto), pageWidth - margin, y, { align: "right" })
      y += 5
    }
    if (p.saldo < -EPS) {
      doc.setTextColor(21, 128, 61)
      doc.text("Saldo a favor", xDet, y)
      doc.text(fmt(-p.saldo), pageWidth - margin, y, { align: "right" })
      y += 5
    }
    y += 3
  }

  // ── Últimos movimientos: débitos (cargos) y créditos (pagos) ──
  const variosPerfiles = perfiles.length > 1
  const ordenados = [...data.movimientos].sort((a, b) =>
    parseFecha(b.fecha).getTime() - parseFecha(a.fecha).getTime() ||
    ordenCategoria(a.categoria) - ordenCategoria(b.categoria) ||
    b.createdAt.localeCompare(a.createdAt)
  )
  const cargos = ordenados.filter((m) => m.tipo === "VENTA_CREDITO").slice(0, MOVIMIENTOS_POR_TIPO)
  const pagos = ordenados.filter((m) => m.tipo === "RECIBO_PAGO").slice(0, MOVIMIENTOS_POR_TIPO)

  const colFecha = margin + 2
  const colConcepto = margin + 26
  const colPerfil = margin + 112
  const colImporte = pageWidth - margin - 2
  const anchoConcepto = (variosPerfiles ? colPerfil : colImporte - 30) - colConcepto - 3

  const tablaMovimientos = (titulo: string, movs: MovimientoConstancia[], esPago: boolean, vacio: string) => {
    sectionTitle(titulo)
    doc.setFillColor(...colors.background)
    doc.rect(margin, y - 4, contentWidth, 6.5, "F")
    doc.setFontSize(8)
    doc.setFont("helvetica", "bold")
    doc.setTextColor(...colors.secondary)
    doc.text("Fecha", colFecha, y)
    doc.text("Concepto", colConcepto, y)
    if (variosPerfiles) doc.text("Cuenta", colPerfil, y)
    doc.text("Importe", colImporte, y, { align: "right" })
    y += 7

    doc.setFont("helvetica", "normal")
    doc.setFontSize(8.5)
    if (movs.length === 0) {
      doc.setTextColor(...colors.muted)
      doc.text(vacio, colFecha, y)
      y += 6.5
    }
    for (const mov of movs) {
      let concepto = mov.descripcion || (esPago ? "Pago" : categoriaLabels[mov.categoria || ""] || "Cargo")
      while (concepto.length > 3 && doc.getTextWidth(concepto) > anchoConcepto) {
        concepto = concepto.slice(0, -4) + "..."
      }
      doc.setTextColor(...colors.secondary)
      doc.text(ddmmyyyy(parseFecha(mov.fecha)), colFecha, y)
      doc.setTextColor(...colors.primary)
      doc.text(concepto, colConcepto, y)
      if (variosPerfiles) {
        doc.setTextColor(...colors.secondary)
        doc.text(perfilLabel({ tipoOcupacion: mov.perfil }), colPerfil, y)
      }
      doc.setTextColor(...(esPago ? colors.positive : colors.negative))
      doc.text(fmt(mov.monto), colImporte, y, { align: "right" })
      y += 2.6
      doc.setDrawColor(241, 245, 249)
      doc.line(margin, y, pageWidth - margin, y)
      y += 4
    }
    y += 3
  }

  tablaMovimientos(`ÚLTIMOS ${MOVIMIENTOS_POR_TIPO} DÉBITOS (CARGOS)`, cargos, false, "La cuenta no registra cargos.")
  tablaMovimientos(`ÚLTIMOS ${MOVIMIENTOS_POR_TIPO} CRÉDITOS (PAGOS)`, pagos, true, "La cuenta no registra pagos.")

  // ── Firma ──
  let yFirma = Math.max(y + 16, pageHeight - 42)
  if (yFirma > pageHeight - 24) {
    doc.addPage()
    yFirma = 50
  }
  const anchoFirma = 70
  const xFirma = pageWidth - margin - anchoFirma
  doc.setDrawColor(...colors.secondary)
  doc.setLineWidth(0.3)
  doc.line(xFirma, yFirma, xFirma + anchoFirma, yFirma)
  doc.setFontSize(9.5)
  doc.setFont("helvetica", "bold")
  doc.setTextColor(...colors.primary)
  doc.text("Mario Bentancor", xFirma + anchoFirma / 2, yFirma + 5.5, { align: "center" })
  doc.setFontSize(8.5)
  doc.setFont("helvetica", "normal")
  doc.setTextColor(...colors.secondary)
  doc.text("Administración", xFirma + anchoFirma / 2, yFirma + 10.5, { align: "center" })

  // ── Pie ──
  doc.setFontSize(7.5)
  doc.setTextColor(...colors.muted)
  doc.text(
    `Válida a la fecha y hora de emisión. Los cargos vencen el día ${DIA_VENCIMIENTO} de cada mes. No incluye pagos pendientes de acreditación.`,
    pageWidth / 2, pageHeight - 10, { align: "center" }
  )
  doc.text("EdificioApp", pageWidth / 2, pageHeight - 5, { align: "center" })

  const fechaArchivo = [
    hoy.getFullYear(),
    String(hoy.getMonth() + 1).padStart(2, "0"),
    String(hoy.getDate()).padStart(2, "0"),
  ].join("-")
  const fileName = `Constancia de deuda - Apto ${data.numero} - ${fechaArchivo}.pdf`
  const arrayBuffer = doc.output("arraybuffer")
  return { arrayBuffer, fileName }
}
