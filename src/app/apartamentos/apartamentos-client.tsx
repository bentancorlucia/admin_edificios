"use client"

import { useState, useMemo, useCallback } from "react"
import { useRouter } from "next/navigation"
import { open } from "@tauri-apps/plugin-shell"
import { BackToHome } from "@/components/back-to-home"
import { Button } from "@/components/ui/button"
import { Card, CardContent } from "@/components/ui/card"
import { Input } from "@/components/ui/input"
import { Badge } from "@/components/ui/badge"
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog"
import { Label } from "@/components/ui/label"
import { Textarea } from "@/components/ui/textarea"
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select"
import { Building2, Plus, Search, Download, FileText, FileCheck2, Share2, Edit, Trash2, AlertCircle, Receipt, Wallet, CheckCircle2, Mail, Calculator, Archive, ArchiveRestore, Repeat } from "lucide-react"
import { Alert, AlertDescription } from "@/components/ui/alert"
import { formatCurrency, formatPhoneForWhatsApp } from "@/lib/utils"
import {
  createApartamento,
  updateApartamento,
  deleteApartamento,
  archivarApartamento,
  restaurarApartamento,
  cambiarTitularApartamento,
  contarMovimientosApartamento,
  generarTransaccionesMensuales,
  obtenerSaldosCuentaCorriente,
  getTransaccionesByApartamento,
  getCreditosPendientes,
  type Transaccion,
  mensajeDeError,
} from "@/lib/database"
import {
  generateApartamentoPDF,
  generatePropietarioPDF,
  generateInquilinoPDF,
} from "@/lib/pdf"
import { generateConstanciaDeudaPDF, type MovimientoConstancia, type PerfilConstancia } from "@/lib/libre-deuda-pdf"
import { savePDFWithDialog } from "@/lib/save-pdf"
import { exportToExcel } from "@/lib/excel-export"
import { toast } from "@/hooks/use-toast"

type Apartamento = {
  id: string
  numero: string
  piso: number | null
  alicuota: number
  gastosComunes: number
  fondoReserva: number
  otrosGastos: number
  tipoOcupacion: "PROPIETARIO" | "INQUILINO"
  contactoNombre: string | null
  contactoApellido: string | null
  contactoCelular: string | null
  contactoEmail: string | null
  notas: string | null
  activo?: boolean
}

type ApartamentoAgrupado = {
  numero: string
  piso: number | null
  propietario: Apartamento | null
  inquilino: Apartamento | null
  // Perfiles archivados que quedaron desplazados por uno activo del mismo tipo
  // (p. ej. el inquilino anterior cuando ya entró uno nuevo).
  archivados: Apartamento[]
}

const cambioFormVacio = {
  contactoNombre: "",
  contactoApellido: "",
  contactoCelular: "",
  contactoEmail: "",
  gastosComunes: "0",
  fondoReserva: "0",
  notas: "",
}

const nombreCompleto = (apt: { contactoNombre: string | null; contactoApellido: string | null }) =>
  apt.contactoNombre ? `${apt.contactoNombre} ${apt.contactoApellido || ""}`.trim() : "Sin contacto"

const esDuplicadoActivo = (error: unknown) =>
  String(error instanceof Error ? error.message : error).includes("UNIQUE constraint failed")

type Props = {
  initialApartamentos: Apartamento[]
  initialSaldos: Record<string, number>
}

const tipoOcupacionLabels = {
  PROPIETARIO: "Propietario",
  INQUILINO: "Inquilino",
}

const tipoOcupacionColors = {
  PROPIETARIO: "default" as const,
  INQUILINO: "secondary" as const,
}

const tipoOcupacionBadge = {
  PROPIETARIO: "P",
  INQUILINO: "I",
}

// Función para agrupar apartamentos por número.
// Por tipo puede haber un perfil activo y varios archivados: el activo ocupa el
// lugar principal y los demás archivados van a "archivados".
function agruparApartamentos(apartamentos: Apartamento[]): ApartamentoAgrupado[] {
  const grupos = new Map<string, ApartamentoAgrupado>()

  apartamentos.forEach((apt) => {
    let grupo = grupos.get(apt.numero)
    if (!grupo) {
      grupo = { numero: apt.numero, piso: apt.piso, propietario: null, inquilino: null, archivados: [] }
      grupos.set(apt.numero, grupo)
    }
    const slot = apt.tipoOcupacion === "PROPIETARIO" ? "propietario" : "inquilino"
    const actual = grupo[slot]
    if (!actual) {
      grupo[slot] = apt
    } else if (actual.activo === false && apt.activo !== false) {
      grupo.archivados.push(actual)
      grupo[slot] = apt
    } else {
      grupo.archivados.push(apt)
    }
  })

  return Array.from(grupos.values()).sort((a, b) => a.numero.localeCompare(b.numero))
}

export function ApartamentosClient({ initialApartamentos, initialSaldos }: Props) {
  const router = useRouter()
  const [apartamentos, setApartamentos] = useState(initialApartamentos)
  const [saldos, setSaldos] = useState(initialSaldos)
  const [search, setSearch] = useState("")
  const [isDialogOpen, setIsDialogOpen] = useState(false)
  const [isDeleteDialogOpen, setIsDeleteDialogOpen] = useState(false)
  const [selectedApartamento, setSelectedApartamento] = useState<Apartamento | null>(null)
  const [isLoading, setIsLoading] = useState(false)
  const [isGenerating, setIsGenerating] = useState(false)
  const [isGenerateDialogOpen, setIsGenerateDialogOpen] = useState(false)
  const [isSuccessDialogOpen, setIsSuccessDialogOpen] = useState(false)
  const [successData, setSuccessData] = useState<{ creadas: number; mes: string } | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [mostrarArchivados, setMostrarArchivados] = useState(false)
  // Cantidad de movimientos del perfil a borrar (para advertir en el diálogo)
  const [movimientosCount, setMovimientosCount] = useState<number | null>(null)
  // Cambio de titular: archiva el perfil actual y crea uno nuevo
  const [cambioActual, setCambioActual] = useState<Apartamento | null>(null)
  const [cambioForm, setCambioForm] = useState(cambioFormVacio)
  const [cambioError, setCambioError] = useState<string | null>(null)
  // Aviso al editar el nombre de un perfil que ya tiene movimientos
  const [avisoNombre, setAvisoNombre] = useState<{ movimientos: number } | null>(null)

  const [formData, setFormData] = useState({
    numero: "",
    piso: "",
    tipoOcupacion: "PROPIETARIO",
    gastosComunes: "0",
    fondoReserva: "0",
    contactoNombre: "",
    contactoApellido: "",
    contactoCelular: "",
    contactoEmail: "",
    notas: "",
  })

  const hayArchivados = useMemo(
    () => apartamentos.some((a) => a.activo === false),
    [apartamentos]
  )

  // Se agrupa SIEMPRE sobre todos los apartamentos (incluidos archivados) para que
  // cada grupo conozca su histórico de perfiles. La ocultación de archivados se
  // hace al renderizar cada sección.
  const apartamentosAgrupados = useMemo(
    () => agruparApartamentos(apartamentos),
    [apartamentos]
  )

  const filteredApartamentos = useMemo(
    () => apartamentosAgrupados.filter((grupo) => {
      if (!grupo.numero.toLowerCase().includes(search.toLowerCase())) return false
      // Si no se muestran archivados, ocultar grupos sin ningún perfil activo
      if (!mostrarArchivados) {
        const propActivo = grupo.propietario && grupo.propietario.activo !== false
        const inqActivo = grupo.inquilino && grupo.inquilino.activo !== false
        if (!propActivo && !inqActivo) return false
      }
      return true
    }),
    [apartamentosAgrupados, search, mostrarArchivados]
  )

  const resetForm = () => {
    setFormData({
      numero: "",
      piso: "",
      tipoOcupacion: "PROPIETARIO",
      gastosComunes: "0",
      fondoReserva: "0",
      contactoNombre: "",
      contactoApellido: "",
      contactoCelular: "",
      contactoEmail: "",
      notas: "",
    })
    setSelectedApartamento(null)
  }

  const openCreateDialog = () => {
    resetForm()
    setError(null)
    setIsDialogOpen(true)
  }

  const openEditDialog = (apt: Apartamento) => {
    setSelectedApartamento(apt)
    setError(null)
    setFormData({
      numero: apt.numero,
      piso: apt.piso?.toString() || "",
      tipoOcupacion: apt.tipoOcupacion,
      gastosComunes: apt.gastosComunes.toString(),
      fondoReserva: apt.fondoReserva.toString(),
      contactoNombre: apt.contactoNombre || "",
      contactoApellido: apt.contactoApellido || "",
      contactoCelular: apt.contactoCelular || "",
      contactoEmail: apt.contactoEmail || "",
      notas: apt.notas || "",
    })
    setIsDialogOpen(true)
  }

  const openDeleteDialog = async (apt: Apartamento) => {
    setSelectedApartamento(apt)
    setMovimientosCount(null)
    setIsDeleteDialogOpen(true)
    try {
      const count = await contarMovimientosApartamento(apt.id)
      setMovimientosCount(count)
    } catch (error) {
      console.error("Error contando movimientos:", error)
      setMovimientosCount(0)
    }
  }

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault()
    setError(null)

    // Si se cambia el nombre de un perfil que ya tiene movimientos, preguntar
    // si es otra persona: en ese caso corresponde archivar y crear uno nuevo,
    // para no reescribir el histórico con el nombre nuevo.
    if (selectedApartamento) {
      const normalizar = (s: string | null) => (s || "").trim().toLowerCase()
      const cambioNombre =
        normalizar(formData.contactoNombre) !== normalizar(selectedApartamento.contactoNombre) ||
        normalizar(formData.contactoApellido) !== normalizar(selectedApartamento.contactoApellido)
      if (cambioNombre && selectedApartamento.contactoNombre) {
        setIsLoading(true)
        try {
          const movimientos = await contarMovimientosApartamento(selectedApartamento.id)
          if (movimientos > 0) {
            setAvisoNombre({ movimientos })
            return
          }
        } catch (error) {
          console.error("Error contando movimientos:", error)
        } finally {
          setIsLoading(false)
        }
      }
    }

    await guardarApartamento()
  }

  const guardarApartamento = async () => {
    setIsLoading(true)
    setError(null)

    try {
      const data = {
        numero: formData.numero,
        piso: formData.piso ? parseInt(formData.piso) : null,
        tipoOcupacion: formData.tipoOcupacion as "PROPIETARIO" | "INQUILINO",
        gastosComunes: parseFloat(formData.gastosComunes) || 0,
        fondoReserva: parseFloat(formData.fondoReserva) || 0,
        otrosGastos: 0,
        contactoNombre: formData.contactoNombre || null,
        contactoApellido: formData.contactoApellido || null,
        contactoCelular: formData.contactoCelular || null,
        contactoEmail: formData.contactoEmail || null,
        notas: formData.notas || null,
      }

      if (selectedApartamento) {
        const result = await updateApartamento(selectedApartamento.id, data)
        setApartamentos((prev) =>
          prev.map((apt) => (apt.id === result.id ? result : apt))
        )
      } else {
        const result = await createApartamento(data)
        setApartamentos((prev) => [...prev, result])
      }

      setIsDialogOpen(false)
      resetForm()
    } catch (error) {
      console.error("Error saving apartamento:", error)
      if (esDuplicadoActivo(error)) {
        const tipo = formData.tipoOcupacion === "INQUILINO" ? "un inquilino" : "un propietario"
        setError(`El apto ${formData.numero} ya tiene ${tipo} activo. Archivalo antes de registrar uno nuevo.`)
      } else {
        setError("Error inesperado. Por favor intenta de nuevo.")
      }
    } finally {
      setIsLoading(false)
    }
  }

  const handleDelete = async () => {
    if (!selectedApartamento) return
    setIsLoading(true)

    try {
      await deleteApartamento(selectedApartamento.id)
      setApartamentos((prev) => prev.filter((apt) => apt.id !== selectedApartamento.id))
      setIsDeleteDialogOpen(false)
      setSelectedApartamento(null)
      setMovimientosCount(null)
    } catch (error) {
      console.error("Error deleting apartamento:", error)
      alert(mensajeDeError(error, "Error al eliminar el apartamento"))
    } finally {
      setIsLoading(false)
    }
  }

  // Archivar (soft-delete): conserva el perfil y su histórico, lo saca de las
  // pantallas operativas. Pensado para el inquilino que se va y la unidad queda
  // solo a nombre del propietario.
  const handleArchivar = async () => {
    if (!selectedApartamento) return
    setIsLoading(true)

    try {
      await archivarApartamento(selectedApartamento.id)
      setApartamentos((prev) =>
        prev.map((apt) => (apt.id === selectedApartamento.id ? { ...apt, activo: false } : apt))
      )
      setIsDeleteDialogOpen(false)
      setSelectedApartamento(null)
      setMovimientosCount(null)
      toast({ title: "Perfil archivado", description: "Se conservó su histórico de pagos. Podés restaurarlo cuando quieras.", variant: "success" })
    } catch (error) {
      console.error("Error archivando apartamento:", error)
      toast({ title: "Error", description: "No se pudo archivar el perfil", variant: "destructive" })
    } finally {
      setIsLoading(false)
    }
  }

  const openCambioDialog = (actual: Apartamento, datos?: Partial<typeof cambioFormVacio>) => {
    setCambioActual(actual)
    setCambioError(null)
    setCambioForm({
      ...cambioFormVacio,
      gastosComunes: actual.gastosComunes.toString(),
      fondoReserva: actual.fondoReserva.toString(),
      ...datos,
    })
  }

  // Desde el aviso de edición: el nombre nuevo es de otra persona
  const pasarEdicionACambio = () => {
    if (!selectedApartamento) return
    const actual = selectedApartamento
    setAvisoNombre(null)
    setIsDialogOpen(false)
    resetForm()
    openCambioDialog(actual, {
      contactoNombre: formData.contactoNombre,
      contactoApellido: formData.contactoApellido,
      contactoCelular: formData.contactoCelular === (actual.contactoCelular || "") ? "" : formData.contactoCelular,
      contactoEmail: formData.contactoEmail === (actual.contactoEmail || "") ? "" : formData.contactoEmail,
      gastosComunes: formData.gastosComunes,
      fondoReserva: formData.fondoReserva,
    })
  }

  const handleCambioTitular = async (e: React.FormEvent) => {
    e.preventDefault()
    if (!cambioActual) return
    if (!cambioForm.contactoNombre.trim()) {
      setCambioError("Ingresá el nombre del nuevo titular.")
      return
    }
    setIsLoading(true)
    setCambioError(null)
    try {
      const { nuevo } = await cambiarTitularApartamento(cambioActual.id, {
        gastosComunes: parseFloat(cambioForm.gastosComunes) || 0,
        fondoReserva: parseFloat(cambioForm.fondoReserva) || 0,
        contactoNombre: cambioForm.contactoNombre.trim() || null,
        contactoApellido: cambioForm.contactoApellido.trim() || null,
        contactoCelular: cambioForm.contactoCelular.trim() || null,
        contactoEmail: cambioForm.contactoEmail.trim() || null,
        notas: cambioForm.notas.trim() || null,
      })
      setApartamentos((prev) => [
        ...prev.map((apt) => (apt.id === cambioActual.id ? { ...apt, activo: false } : apt)),
        nuevo,
      ])
      toast({
        title: `${tipoOcupacionLabels[cambioActual.tipoOcupacion]} cambiado`,
        description: `${nombreCompleto(cambioActual)} quedó archivado con su histórico. Nuevo titular: ${nombreCompleto(nuevo)}.`,
        variant: "success",
      })
      setCambioActual(null)
    } catch (error) {
      console.error("Error cambiando titular:", error)
      setCambioError(
        esDuplicadoActivo(error)
          ? `El apto ${cambioActual.numero} ya tiene otro ${tipoOcupacionLabels[cambioActual.tipoOcupacion].toLowerCase()} activo.`
          : "No se pudo realizar el cambio. No se modificó ningún perfil."
      )
    } finally {
      setIsLoading(false)
    }
  }

  const handleRestaurar = async (apt: Apartamento) => {
    try {
      await restaurarApartamento(apt.id)
      setApartamentos((prev) =>
        prev.map((a) => (a.id === apt.id ? { ...a, activo: true } : a))
      )
      toast({ title: "Perfil restaurado", description: `Apto ${apt.numero} reactivado.`, variant: "success" })
    } catch (error) {
      console.error("Error restaurando apartamento:", error)
      const description = esDuplicadoActivo(error)
        ? `El apto ${apt.numero} ya tiene un ${tipoOcupacionLabels[apt.tipoOcupacion].toLowerCase()} activo. Archivalo antes de restaurar este.`
        : "No se pudo restaurar el perfil"
      toast({ title: "Error", description, variant: "destructive" })
    }
  }

  // Memoizar handlers para evitar re-creación en cada render
  const handleGeneratePDF = useCallback(async (apt: Apartamento) => {
    try {
      const result = generateApartamentoPDF(apt)
      const saved = await savePDFWithDialog(result)
      if (saved) toast({ title: "PDF guardado", description: `Reporte del apartamento ${apt.numero} guardado correctamente`, variant: "success" })
    } catch (error) {
      console.error("Error al generar PDF:", error)
      toast({ title: "Error", description: "No se pudo generar el PDF", variant: "destructive" })
    }
  }, [])

  const handleGeneratePropietarioPDF = useCallback(async (grupo: ApartamentoAgrupado) => {
    if (!grupo.propietario) return
    try {
      const transacciones = await getTransaccionesByApartamento(grupo.propietario.id)
      const result = generatePropietarioPDF(grupo, saldos, transacciones)
      const saved = await savePDFWithDialog(result)
      if (saved) toast({ title: "PDF guardado", description: `Reporte de propietario del Apto ${grupo.numero} guardado correctamente`, variant: "success" })
    } catch (error) {
      console.error("Error al generar PDF:", error)
      toast({
        title: "Error",
        description: "No se pudo generar el PDF",
        variant: "destructive",
      })
    }
  }, [saldos])

  const handleGenerateInquilinoPDF = useCallback(async (grupo: ApartamentoAgrupado) => {
    if (!grupo.inquilino) return
    try {
      const transacciones = await getTransaccionesByApartamento(grupo.inquilino.id)
      const result = generateInquilinoPDF(grupo, saldos, transacciones)
      const saved = await savePDFWithDialog(result)
      if (saved) toast({ title: "PDF guardado", description: `Reporte de inquilino del Apto ${grupo.numero} guardado correctamente`, variant: "success" })
    } catch (error) {
      console.error("Error al generar PDF:", error)
      toast({
        title: "Error",
        description: "No se pudo generar el PDF",
        variant: "destructive",
      })
    }
  }, [saldos])

  // Constancia de deuda ("libre de deuda") de la unidad: incluye los perfiles
  // activos y, como la deuda de gastos comunes sigue a la unidad, también los
  // perfiles anteriores (archivados) que hayan quedado con saldo pendiente.
  const handleGenerarConstanciaDeuda = useCallback(async (grupo: ApartamentoAgrupado) => {
    try {
      const saldosActuales = await obtenerSaldosCuentaCorriente()
      setSaldos(saldosActuales)

      const todos = [grupo.propietario, grupo.inquilino, ...grupo.archivados].filter(
        (a): a is Apartamento => !!a
      )
      let incluidos = todos.filter(
        (a) => a.activo !== false || Math.abs(saldosActuales[a.id] || 0) > 0.005
      )
      if (incluidos.length === 0) incluidos = todos.slice(0, 1)
      // Activos primero; dentro de cada grupo, propietario antes que inquilino
      incluidos.sort((a, b) =>
        Number(a.activo === false) - Number(b.activo === false) ||
        Number(a.tipoOcupacion === "INQUILINO") - Number(b.tipoOcupacion === "INQUILINO")
      )

      const perfiles: PerfilConstancia[] = []
      const movimientos: MovimientoConstancia[] = []

      for (const apt of incluidos) {
        const [creditosPendientes, transacciones] = await Promise.all([
          getCreditosPendientes(apt.id),
          getTransaccionesByApartamento(apt.id),
        ])
        perfiles.push({
          tipoOcupacion: apt.tipoOcupacion,
          archivado: apt.activo === false,
          nombre: apt.contactoNombre ? nombreCompleto(apt) : null,
          celular: apt.contactoCelular,
          email: apt.contactoEmail,
          cuotaMensual: apt.gastosComunes + apt.fondoReserva + (apt.otrosGastos || 0),
          saldo: saldosActuales[apt.id] || 0,
          creditosPendientes: creditosPendientes.map((c) => ({
            fecha: c.fecha,
            categoria: c.categoria,
            pendiente: c.pendiente,
          })),
        })
        for (const t of transacciones) {
          if (t.tipo !== "VENTA_CREDITO" && t.tipo !== "RECIBO_PAGO") continue
          movimientos.push({
            fecha: t.fecha,
            tipo: t.tipo,
            categoria: t.categoria,
            descripcion: t.descripcion,
            monto: t.monto,
            perfil: apt.tipoOcupacion,
            createdAt: t.createdAt,
          })
        }
      }

      const result = generateConstanciaDeudaPDF({
        numero: grupo.numero,
        piso: grupo.piso,
        perfiles,
        movimientos,
        fechaEmision: new Date(),
      })
      const saved = await savePDFWithDialog(result)
      if (saved) toast({ title: "Constancia guardada", description: `Constancia de deuda del Apto ${grupo.numero} guardada correctamente`, variant: "success" })
    } catch (error) {
      console.error("Error al generar constancia de deuda:", error)
      toast({ title: "Error", description: "No se pudo generar la constancia de deuda", variant: "destructive" })
    }
  }, [])

  const handleShareWhatsApp = useCallback(async (apt: Apartamento) => {
    const saldoActual = saldos[apt.id] || 0
    const contacto = apt.contactoNombre ? `${apt.contactoNombre} ${apt.contactoApellido || ''}`.trim() : 'Sin contacto'
    const message = `Hola ${contacto}.\n\nLe escribo desde la administración del edificio respecto al Apartamento ${apt.numero}.\n\nSaldo Actual: ${formatCurrency(Math.abs(saldoActual))} ${saldoActual > 0 ? '(Deudor)' : saldoActual < 0 ? '(A favor)' : '(Sin saldo)'}`
    const url = `https://wa.me/?text=${encodeURIComponent(message)}`
    await open(url)
  }, [saldos])

  const handleShareWhatsAppGrupo = useCallback(async (grupo: ApartamentoAgrupado, tipo: 'propietario' | 'inquilino') => {
    const apt = tipo === 'propietario' ? grupo.propietario : grupo.inquilino
    if (!apt) return
    if (!apt.contactoCelular) return
    const saldoActual = saldos[apt.id] || 0
    const contacto = apt.contactoNombre ? `${apt.contactoNombre} ${apt.contactoApellido || ''}`.trim() : 'Sin contacto'
    const message = `Hola ${contacto}.\n\nLe escribo desde la administración del edificio respecto al Apartamento ${grupo.numero}.\n\nSaldo Actual: ${formatCurrency(Math.abs(saldoActual))} ${saldoActual > 0 ? '(Deudor)' : saldoActual < 0 ? '(A favor)' : '(Sin saldo)'}`
    const url = `https://wa.me/${formatPhoneForWhatsApp(apt.contactoCelular)}?text=${encodeURIComponent(message)}`
    await open(url)
  }, [saldos])

  const handleSendGmailGrupo = useCallback(async (grupo: ApartamentoAgrupado, tipo: 'propietario' | 'inquilino') => {
    const apt = tipo === 'propietario' ? grupo.propietario : grupo.inquilino
    if (!apt) return
    if (!apt.contactoEmail) return
    const saldoActual = saldos[apt.id] || 0
    const contacto = apt.contactoNombre ? `${apt.contactoNombre} ${apt.contactoApellido || ''}`.trim() : ''
    const subject = `Administración del Edificio - Apartamento ${grupo.numero}`
    const body = `Estimado/a ${contacto},\n\nLe escribo desde la administración del edificio respecto al Apartamento ${grupo.numero}.\n\nSaldo Actual: ${formatCurrency(Math.abs(saldoActual))} ${saldoActual > 0 ? '(Deudor)' : saldoActual < 0 ? '(A favor)' : '(Sin saldo)'}\n\nSaludos cordiales.`
    const url = `https://mail.google.com/mail/?view=cm&fs=1&to=${encodeURIComponent(apt.contactoEmail)}&su=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}`
    await open(url)
  }, [saldos])

  const handleExport = useCallback(async () => {
    const headers = ["Número", "Piso", "Tipo", "Contacto", "Gastos Comunes", "Fondo Reserva", "Otros Gastos", "Total Mensual"]
    const rows = apartamentos.map((apt) => [
      apt.numero,
      apt.piso ?? "",
      tipoOcupacionLabels[apt.tipoOcupacion],
      apt.contactoNombre ? `${apt.contactoNombre} ${apt.contactoApellido || ''}`.trim() : "",
      apt.gastosComunes,
      apt.fondoReserva,
      apt.otrosGastos,
      apt.gastosComunes + apt.fondoReserva + apt.otrosGastos,
    ])

    await exportToExcel({
      filename: "apartamentos",
      sheetName: "Apartamentos",
      headers,
      rows,
    })

    toast({
      title: "Excel descargado",
      description: "Lista de apartamentos exportada correctamente",
      variant: "success",
    })
  }, [apartamentos])

  const handleGenerarTransacciones = async () => {
    setIsGenerating(true)
    setError(null)
    setIsGenerateDialogOpen(false)

    try {
      const result = await generarTransaccionesMensuales()
      // Guardar datos y mostrar modal de éxito
      setSuccessData(result)
      setIsSuccessDialogOpen(true)

      // Actualizar saldos después de generar transacciones
      const saldosData = await obtenerSaldosCuentaCorriente()
      setSaldos(saldosData)
    } catch (err) {
      console.error("Error generando transacciones:", err)
      setError(`${err instanceof Error ? err.message : "Error desconocido"}`)
    } finally {
      setIsGenerating(false)
    }
  }

  return (
    <div className="space-y-8 px-4 md:px-8 lg:px-12 py-6">
      {/* Header con gradiente */}
      <div className="relative overflow-hidden rounded-2xl bg-gradient-to-br from-blue-600 via-blue-700 to-indigo-800 p-6 text-white shadow-xl">
        <div className="absolute inset-0 bg-[url('data:image/svg+xml;base64,PHN2ZyB3aWR0aD0iNjAiIGhlaWdodD0iNjAiIHZpZXdCb3g9IjAgMCA2MCA2MCIgeG1sbnM9Imh0dHA6Ly93d3cudzMub3JnLzIwMDAvc3ZnIj48ZyBmaWxsPSJub25lIiBmaWxsLXJ1bGU9ImV2ZW5vZGQiPjxnIGZpbGw9IiNmZmZmZmYiIGZpbGwtb3BhY2l0eT0iMC4wNCI+PHBhdGggZD0iTTM2IDM0djZoNnYtNmgtNnptMC0xMHY2aDZ2LTZoLTZ6bTEwIDEwdjZoNnYtNmgtNnptMC0xMHY2aDZ2LTZoLTZ6Ii8+PC9nPjwvZz48L3N2Zz4=')] opacity-50"></div>
        <div className="relative flex flex-col gap-4 md:flex-row md:items-center md:justify-between">
          <div>
            <BackToHome dark />
            <div className="flex items-center gap-3 mb-2">
              <div className="flex h-12 w-12 items-center justify-center rounded-xl bg-white/20 backdrop-blur-sm">
                <Building2 className="h-6 w-6 text-white" />
              </div>
              <div>
                <h1 className="text-2xl font-bold tracking-tight">Apartamentos</h1>
                <p className="text-blue-100 text-sm">
                  Gestión de unidades, propietarios e inquilinos
                </p>
              </div>
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            <Button
              variant="secondary"
              onClick={handleExport}
              className="bg-white/20 text-white border-0 hover:bg-white/30 backdrop-blur-sm"
            >
              <Download className="h-4 w-4 mr-2" />
              Exportar
            </Button>
            <Button
              variant="secondary"
              onClick={() => router.push("/importes-generales")}
              className="bg-white/20 text-white border-0 hover:bg-white/30 backdrop-blur-sm"
            >
              <Calculator className="h-4 w-4 mr-2" />
              Importes Generales
            </Button>
            <AlertDialog open={isGenerateDialogOpen} onOpenChange={setIsGenerateDialogOpen}>
              <AlertDialogTrigger asChild>
                <Button
                  variant="secondary"
                  disabled={isGenerating}
                  className="bg-white/20 text-white border-0 hover:bg-white/30 backdrop-blur-sm"
                >
                  <Receipt className="h-4 w-4 mr-2" />
                  {isGenerating ? "Generando..." : "Generar Transacciones"}
                </Button>
              </AlertDialogTrigger>
              <AlertDialogContent>
                <AlertDialogHeader>
                  <AlertDialogTitle>Generar Transacciones del Mes</AlertDialogTitle>
                  <AlertDialogDescription>
                    Se generarán cargos de Gastos Comunes y Fondo de Reserva para todos los apartamentos que tengan montos configurados.
                    <br /><br />
                    <strong>Apartamentos con montos:</strong> {apartamentos.filter(a => a.gastosComunes > 0 || a.fondoReserva > 0).length} de {apartamentos.length}
                  </AlertDialogDescription>
                </AlertDialogHeader>
                <AlertDialogFooter>
                  <AlertDialogCancel>Cancelar</AlertDialogCancel>
                  <Button
                    onClick={handleGenerarTransacciones}
                    disabled={isGenerating}
                    className="bg-green-600 hover:bg-green-700"
                  >
                    {isGenerating ? "Generando..." : "Generar Transacciones"}
                  </Button>
                </AlertDialogFooter>
              </AlertDialogContent>
            </AlertDialog>
            <Button
              onClick={openCreateDialog}
              className="bg-white/20 text-white border-0 hover:bg-white/30 backdrop-blur-sm"
            >
              <Plus className="h-4 w-4 mr-2" />
              Nuevo Apartamento
            </Button>
          </div>
        </div>
      </div>

      {/* Actions Bar */}
      <div className="flex flex-col sm:flex-row gap-4">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 h-4 w-4 text-slate-400" />
          <Input
            placeholder="Buscar apartamento..."
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className="pl-10"
          />
        </div>
        {hayArchivados && (
          <Button
            variant={mostrarArchivados ? "secondary" : "outline"}
            onClick={() => setMostrarArchivados((v) => !v)}
            className="gap-2 whitespace-nowrap"
          >
            <Archive className="h-4 w-4" />
            {mostrarArchivados ? "Ocultar archivados" : "Ver archivados"}
          </Button>
        )}
      </div>

      {/* Mensaje de error */}
      {error && !isDialogOpen && (
        <Alert variant="destructive" className="mb-4">
          <AlertCircle className="h-4 w-4" />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}

      {/* Apartments Grid */}
      <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4 gap-4">
        {filteredApartamentos.length === 0 ? (
          <div className="col-span-full text-center py-12">
            <Building2 className="h-12 w-12 text-slate-300 mx-auto mb-4" />
            <p className="text-slate-500">No hay apartamentos registrados</p>
          </div>
        ) : (
          filteredApartamentos.map((grupo) => {
            const propActivo = !!grupo.propietario && grupo.propietario.activo !== false
            const inqActivo = !!grupo.inquilino && grupo.inquilino.activo !== false
            const archivadosVisibles = mostrarArchivados ? grupo.archivados : []
            const aptPrincipal = grupo.propietario || grupo.inquilino!

            return (
              <Card key={grupo.numero} className="group hover:shadow-md transition-all duration-200 border-slate-200 hover:border-slate-300">
                <CardContent className="p-4">
                  {/* Header compacto */}
                  <div className="flex items-center justify-between mb-3">
                    <div className="flex items-center gap-3">
                      <div className="h-10 w-10 rounded-lg bg-gradient-to-br from-blue-500 to-blue-600 flex items-center justify-center shadow-sm">
                        <span className="text-white font-bold text-sm">{grupo.numero}</span>
                      </div>
                      <div>
                        <h3 className="font-semibold text-slate-900">Apto {grupo.numero}</h3>
                        <p className="text-xs text-slate-500">Piso {grupo.piso || 'N/A'}</p>
                      </div>
                    </div>
                    <div className="flex items-center gap-1">
                      <Button
                        variant="ghost"
                        size="sm"
                        className="h-6 w-6 p-0 text-emerald-600 hover:bg-emerald-100"
                        onClick={() => handleGenerarConstanciaDeuda(grupo)}
                        title="Constancia de deuda (libre de deuda)"
                      >
                        <FileCheck2 className="h-3.5 w-3.5" />
                      </Button>
                      {grupo.propietario && (mostrarArchivados || grupo.propietario.activo !== false) && (
                        <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-blue-100 text-blue-700">P</span>
                      )}
                      {grupo.inquilino && (mostrarArchivados || grupo.inquilino.activo !== false) && (
                        <span className="text-[10px] font-bold px-1.5 py-0.5 rounded bg-purple-100 text-purple-700">I</span>
                      )}
                    </div>
                  </div>

                  {/* Sección Propietario */}
                  {grupo.propietario && (mostrarArchivados || grupo.propietario.activo !== false) && (
                    <div className={`mb-3 p-3 rounded-lg border ${grupo.propietario.activo === false ? "bg-slate-100/70 border-slate-200 opacity-70" : "bg-blue-50/70 border-blue-100"}`}>
                      <div className="flex items-center justify-between mb-2">
                        <span className="flex items-center gap-1.5 text-[10px] font-bold text-blue-600 uppercase tracking-wide">
                          Propietario
                          {grupo.propietario.activo === false && (
                            <span className="px-1.5 py-0.5 rounded bg-slate-200 text-slate-600 normal-case tracking-normal">Archivado</span>
                          )}
                        </span>
                        <div className="flex gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity">
                          {grupo.propietario.activo === false ? (
                            <Button variant="ghost" size="sm" className="h-6 px-2 text-emerald-600 hover:bg-emerald-100" onClick={() => handleRestaurar(grupo.propietario!)} title="Restaurar">
                              <ArchiveRestore className="h-3.5 w-3.5 mr-1" /><span className="text-xs">Restaurar</span>
                            </Button>
                          ) : (
                            <>
                              <Button variant="ghost" size="sm" className="h-6 w-6 p-0 text-blue-600 hover:bg-blue-100" onClick={() => handleGeneratePropietarioPDF(grupo)} title="PDF">
                                <FileText className="h-3.5 w-3.5" />
                              </Button>
                              {grupo.propietario?.contactoCelular && (
                                <Button variant="ghost" size="sm" className="h-6 w-6 p-0 text-green-600 hover:bg-green-100" onClick={() => handleShareWhatsAppGrupo(grupo, 'propietario')} title="WhatsApp">
                                  <Share2 className="h-3.5 w-3.5" />
                                </Button>
                              )}
                              {grupo.propietario?.contactoEmail && (
                                <Button variant="ghost" size="sm" className="h-6 w-6 p-0 text-red-500 hover:bg-red-100" onClick={() => handleSendGmailGrupo(grupo, 'propietario')} title="Gmail">
                                  <Mail className="h-3.5 w-3.5" />
                                </Button>
                              )}
                              <Button variant="ghost" size="sm" className="h-6 w-6 p-0 text-blue-600 hover:bg-blue-100" onClick={() => openCambioDialog(grupo.propietario!)} title="Cambiar propietario (archiva el actual)">
                                <Repeat className="h-3.5 w-3.5" />
                              </Button>
                              <Button variant="ghost" size="sm" className="h-6 w-6 p-0 text-slate-600 hover:bg-slate-100" onClick={() => openEditDialog(grupo.propietario!)} title="Editar">
                                <Edit className="h-3.5 w-3.5" />
                              </Button>
                              <Button variant="ghost" size="sm" className="h-6 w-6 p-0 text-red-500 hover:bg-red-100" onClick={() => openDeleteDialog(grupo.propietario!)} title="Eliminar">
                                <Trash2 className="h-3.5 w-3.5" />
                              </Button>
                            </>
                          )}
                        </div>
                      </div>
                      <p className="font-medium text-slate-800 text-sm truncate">
                        {grupo.propietario.contactoNombre
                          ? `${grupo.propietario.contactoNombre} ${grupo.propietario.contactoApellido || ''}`.trim()
                          : <span className="text-slate-400 italic">Sin contacto</span>
                        }
                      </p>
                      {grupo.propietario.contactoCelular && (
                        <p className="text-xs text-slate-500 mt-0.5">{grupo.propietario.contactoCelular}</p>
                      )}
                      <div className="flex items-center justify-between mt-2 pt-2 border-t border-blue-200/50">
                        <div className="flex gap-3 text-xs">
                          <span className="text-slate-500">GC: <span className="font-medium text-slate-700">{formatCurrency(grupo.propietario.gastosComunes)}</span></span>
                          <span className="text-slate-500">FR: <span className="font-medium text-slate-700">{formatCurrency(grupo.propietario.fondoReserva)}</span></span>
                        </div>
                        <span className="text-xs font-bold text-blue-700">{formatCurrency(grupo.propietario.gastosComunes + grupo.propietario.fondoReserva)}</span>
                      </div>
                      <div className="flex items-center justify-between mt-2 pt-2 border-t border-blue-200/50">
                        <span className="text-xs text-slate-500 flex items-center gap-1">
                          <Wallet className="h-3 w-3" /> Saldo
                        </span>
                        <span className={`text-xs font-bold ${(saldos[grupo.propietario.id] || 0) > 0 ? 'text-red-600' : (saldos[grupo.propietario.id] || 0) < 0 ? 'text-green-600' : 'text-slate-500'}`}>
                          {(saldos[grupo.propietario.id] || 0) > 0 ? '-' : (saldos[grupo.propietario.id] || 0) < 0 ? '+' : ''}
                          {formatCurrency(Math.abs(saldos[grupo.propietario.id] || 0))}
                        </span>
                      </div>
                    </div>
                  )}

                  {/* Sección Inquilino */}
                  {grupo.inquilino && (mostrarArchivados || grupo.inquilino.activo !== false) && (
                    <div className={`mb-3 p-3 rounded-lg border ${grupo.inquilino.activo === false ? "bg-slate-100/70 border-slate-200 opacity-70" : "bg-purple-50/70 border-purple-100"}`}>
                      <div className="flex items-center justify-between mb-2">
                        <span className="flex items-center gap-1.5 text-[10px] font-bold text-purple-600 uppercase tracking-wide">
                          Inquilino
                          {grupo.inquilino.activo === false && (
                            <span className="px-1.5 py-0.5 rounded bg-slate-200 text-slate-600 normal-case tracking-normal">Archivado</span>
                          )}
                        </span>
                        <div className="flex gap-0.5 opacity-0 group-hover:opacity-100 transition-opacity">
                          {grupo.inquilino.activo === false ? (
                            <Button variant="ghost" size="sm" className="h-6 px-2 text-emerald-600 hover:bg-emerald-100" onClick={() => handleRestaurar(grupo.inquilino!)} title="Restaurar">
                              <ArchiveRestore className="h-3.5 w-3.5 mr-1" /><span className="text-xs">Restaurar</span>
                            </Button>
                          ) : (
                            <>
                              <Button variant="ghost" size="sm" className="h-6 w-6 p-0 text-purple-600 hover:bg-purple-100" onClick={() => handleGenerateInquilinoPDF(grupo)} title="PDF">
                                <FileText className="h-3.5 w-3.5" />
                              </Button>
                              {grupo.inquilino?.contactoCelular && (
                                <Button variant="ghost" size="sm" className="h-6 w-6 p-0 text-green-600 hover:bg-green-100" onClick={() => handleShareWhatsAppGrupo(grupo, 'inquilino')} title="WhatsApp">
                                  <Share2 className="h-3.5 w-3.5" />
                                </Button>
                              )}
                              {grupo.inquilino?.contactoEmail && (
                                <Button variant="ghost" size="sm" className="h-6 w-6 p-0 text-red-500 hover:bg-red-100" onClick={() => handleSendGmailGrupo(grupo, 'inquilino')} title="Gmail">
                                  <Mail className="h-3.5 w-3.5" />
                                </Button>
                              )}
                              <Button variant="ghost" size="sm" className="h-6 w-6 p-0 text-purple-600 hover:bg-purple-100" onClick={() => openCambioDialog(grupo.inquilino!)} title="Cambiar inquilino (archiva el actual)">
                                <Repeat className="h-3.5 w-3.5" />
                              </Button>
                              <Button variant="ghost" size="sm" className="h-6 w-6 p-0 text-slate-600 hover:bg-slate-100" onClick={() => openEditDialog(grupo.inquilino!)} title="Editar">
                                <Edit className="h-3.5 w-3.5" />
                              </Button>
                              <Button variant="ghost" size="sm" className="h-6 w-6 p-0 text-red-500 hover:bg-red-100" onClick={() => openDeleteDialog(grupo.inquilino!)} title="Eliminar">
                                <Trash2 className="h-3.5 w-3.5" />
                              </Button>
                            </>
                          )}
                        </div>
                      </div>
                      <p className="font-medium text-slate-800 text-sm truncate">
                        {grupo.inquilino.contactoNombre
                          ? `${grupo.inquilino.contactoNombre} ${grupo.inquilino.contactoApellido || ''}`.trim()
                          : <span className="text-slate-400 italic">Sin contacto</span>
                        }
                      </p>
                      {grupo.inquilino.contactoCelular && (
                        <p className="text-xs text-slate-500 mt-0.5">{grupo.inquilino.contactoCelular}</p>
                      )}
                      <div className="flex items-center justify-between mt-2 pt-2 border-t border-purple-200/50">
                        <div className="flex gap-3 text-xs">
                          <span className="text-slate-500">GC: <span className="font-medium text-slate-700">{formatCurrency(grupo.inquilino.gastosComunes)}</span></span>
                          <span className="text-slate-500">FR: <span className="font-medium text-slate-700">{formatCurrency(grupo.inquilino.fondoReserva)}</span></span>
                        </div>
                        <span className="text-xs font-bold text-purple-700">{formatCurrency(grupo.inquilino.gastosComunes + grupo.inquilino.fondoReserva)}</span>
                      </div>
                      <div className="flex items-center justify-between mt-2 pt-2 border-t border-purple-200/50">
                        <span className="text-xs text-slate-500 flex items-center gap-1">
                          <Wallet className="h-3 w-3" /> Saldo
                        </span>
                        <span className={`text-xs font-bold ${(saldos[grupo.inquilino.id] || 0) > 0 ? 'text-red-600' : (saldos[grupo.inquilino.id] || 0) < 0 ? 'text-green-600' : 'text-slate-500'}`}>
                          {(saldos[grupo.inquilino.id] || 0) > 0 ? '-' : (saldos[grupo.inquilino.id] || 0) < 0 ? '+' : ''}
                          {formatCurrency(Math.abs(saldos[grupo.inquilino.id] || 0))}
                        </span>
                      </div>
                    </div>
                  )}

                  {/* Perfiles archivados anteriores (histórico) */}
                  {archivadosVisibles.map((arch) => (
                    <div key={arch.id} className="mb-3 p-2 rounded-lg border bg-slate-100/70 border-slate-200 opacity-70 flex items-center justify-between gap-2">
                      <div className="min-w-0">
                        <p className="text-[10px] font-bold text-slate-500 uppercase tracking-wide">
                          {tipoOcupacionLabels[arch.tipoOcupacion]} anterior · Archivado
                        </p>
                        <p className="text-xs text-slate-700 truncate">
                          {arch.contactoNombre
                            ? `${arch.contactoNombre} ${arch.contactoApellido || ''}`.trim()
                            : <span className="text-slate-400 italic">Sin contacto</span>}
                          {(saldos[arch.id] || 0) !== 0 && (
                            <span className={`ml-2 font-bold ${(saldos[arch.id] || 0) > 0 ? 'text-red-600' : 'text-green-600'}`}>
                              {(saldos[arch.id] || 0) > 0 ? '-' : '+'}{formatCurrency(Math.abs(saldos[arch.id] || 0))}
                            </span>
                          )}
                        </p>
                      </div>
                      <Button variant="ghost" size="sm" className="h-6 px-2 text-emerald-600 hover:bg-emerald-100 shrink-0" onClick={() => handleRestaurar(arch)} title="Restaurar">
                        <ArchiveRestore className="h-3.5 w-3.5 mr-1" /><span className="text-xs">Restaurar</span>
                      </Button>
                    </div>
                  ))}

                  {/* Botón para agregar el tipo faltante (sin perfil activo) */}
                  {(!propActivo || !inqActivo) && (
                    <Button
                      variant="outline"
                      size="sm"
                      className="w-full border-dashed text-xs h-8"
                      onClick={() => {
                        const tipoFaltante = propActivo ? "INQUILINO" : "PROPIETARIO"
                        setFormData({
                          numero: grupo.numero,
                          piso: grupo.piso?.toString() || "",
                          tipoOcupacion: tipoFaltante,
                          gastosComunes: "0",
                          fondoReserva: "0",
                          contactoNombre: "",
                          contactoApellido: "",
                          contactoCelular: "",
                          contactoEmail: "",
                          notas: "",
                        })
                        setSelectedApartamento(null)
                        setError(null)
                        setIsDialogOpen(true)
                      }}
                    >
                      <Plus className="h-3 w-3 mr-1" />
                      Agregar {propActivo ? "Inquilino" : "Propietario"}
                    </Button>
                  )}
                </CardContent>
              </Card>
            )
          })
        )}
      </div>

      {/* Create/Edit Dialog */}
      <Dialog open={isDialogOpen} onOpenChange={setIsDialogOpen}>
        <DialogContent className="max-w-md max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              {selectedApartamento ? "Editar Apartamento" : "Nuevo Apartamento"}
            </DialogTitle>
          </DialogHeader>
          <form onSubmit={handleSubmit} className="space-y-3">
            {error && (
              <Alert variant="destructive">
                <AlertCircle className="h-4 w-4" />
                <AlertDescription>{error}</AlertDescription>
              </Alert>
            )}

            {/* Número, Piso y Tipo */}
            <div className="grid grid-cols-4 gap-3">
              <div className="col-span-1 space-y-1">
                <Label htmlFor="numero" className="text-xs">Número *</Label>
                <Input
                  id="numero"
                  placeholder="101"
                  value={formData.numero}
                  onChange={(e) => setFormData({ ...formData, numero: e.target.value })}
                  required
                  className="h-9"
                />
              </div>
              <div className="col-span-1 space-y-1">
                <Label htmlFor="piso" className="text-xs">Piso</Label>
                <Input
                  id="piso"
                  type="number"
                  placeholder="1"
                  value={formData.piso}
                  onChange={(e) => setFormData({ ...formData, piso: e.target.value })}
                  className="h-9"
                />
              </div>
              <div className="col-span-2 space-y-1">
                <Label htmlFor="tipoOcupacion" className="text-xs">Tipo *</Label>
                <Select
                  value={formData.tipoOcupacion}
                  onValueChange={(value) => setFormData({ ...formData, tipoOcupacion: value })}
                >
                  <SelectTrigger className="h-9">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    <SelectItem value="PROPIETARIO">Propietario (P)</SelectItem>
                    <SelectItem value="INQUILINO">Inquilino (I)</SelectItem>
                  </SelectContent>
                </Select>
              </div>
            </div>
            <p className="text-xs text-slate-500 -mt-1">
              Puedes crear un registro de Propietario y otro de Inquilino para el mismo apartamento
            </p>

            {/* Gastos */}
            <div className="grid grid-cols-2 gap-3">
              <div className="space-y-1">
                <Label htmlFor="gastosComunes" className="text-xs">Gastos Comunes</Label>
                <Input
                  id="gastosComunes"
                  type="number"
                  min="0"
                  step="0.01"
                  value={formData.gastosComunes}
                  onChange={(e) => setFormData({ ...formData, gastosComunes: e.target.value })}
                  className="h-9"
                />
              </div>
              <div className="space-y-1">
                <Label htmlFor="fondoReserva" className="text-xs">Fondo de Reserva</Label>
                <Input
                  id="fondoReserva"
                  type="number"
                  min="0"
                  step="0.01"
                  value={formData.fondoReserva}
                  onChange={(e) => setFormData({ ...formData, fondoReserva: e.target.value })}
                  className="h-9"
                />
              </div>
            </div>

            {/* Contacto */}
            <div className="border-t pt-3">
              <p className="text-sm font-medium text-slate-700 mb-2">
                Contacto ({tipoOcupacionLabels[formData.tipoOcupacion as keyof typeof tipoOcupacionLabels]})
              </p>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label htmlFor="contactoNombre" className="text-xs">Nombre</Label>
                  <Input
                    id="contactoNombre"
                    placeholder="Nombre"
                    value={formData.contactoNombre}
                    onChange={(e) => setFormData({ ...formData, contactoNombre: e.target.value })}
                    className="h-9"
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="contactoApellido" className="text-xs">Apellido</Label>
                  <Input
                    id="contactoApellido"
                    placeholder="Apellido"
                    value={formData.contactoApellido}
                    onChange={(e) => setFormData({ ...formData, contactoApellido: e.target.value })}
                    className="h-9"
                  />
                </div>
              </div>
              <div className="grid grid-cols-2 gap-3 mt-2">
                <div className="space-y-1">
                  <Label htmlFor="contactoCelular" className="text-xs">Celular</Label>
                  <Input
                    id="contactoCelular"
                    placeholder="099 123 456"
                    value={formData.contactoCelular}
                    onChange={(e) => setFormData({ ...formData, contactoCelular: e.target.value })}
                    className="h-9"
                  />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="contactoEmail" className="text-xs">Email</Label>
                  <Input
                    id="contactoEmail"
                    type="email"
                    placeholder="ejemplo@correo.com"
                    value={formData.contactoEmail}
                    onChange={(e) => setFormData({ ...formData, contactoEmail: e.target.value })}
                    className="h-9"
                  />
                </div>
              </div>
            </div>

            <div className="space-y-1">
              <Label htmlFor="notas" className="text-xs">Notas</Label>
              <Textarea
                id="notas"
                placeholder="Notas adicionales..."
                value={formData.notas}
                onChange={(e) => setFormData({ ...formData, notas: e.target.value })}
                className="min-h-[60px] resize-none"
              />
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setIsDialogOpen(false)}
              >
                Cancelar
              </Button>
              <Button type="submit" size="sm" disabled={isLoading}>
                {isLoading ? "Guardando..." : "Guardar"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* Aviso: se editó el nombre de un perfil con movimientos */}
      <AlertDialog open={!!avisoNombre} onOpenChange={(open) => !open && setAvisoNombre(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>¿Es otra persona?</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <span>
                Estás cambiando el nombre de <strong>{selectedApartamento ? nombreCompleto(selectedApartamento) : ""}</strong> a{" "}
                <strong>{`${formData.contactoNombre} ${formData.contactoApellido}`.trim() || "(sin nombre)"}</strong>.
                Este perfil tiene <strong>{avisoNombre?.movimientos}</strong> movimiento{avisoNombre?.movimientos === 1 ? "" : "s"}.
                <br /><br />
                Si es <strong>otra persona</strong> (por ejemplo, un inquilino nuevo), conviene usar <strong>Cambiar {selectedApartamento ? tipoOcupacionLabels[selectedApartamento.tipoOcupacion].toLowerCase() : ""}</strong>:
                el perfil actual queda archivado con su nombre e histórico, y se crea uno nuevo.
                <br /><br />
                Si solo estás <strong>corrigiendo</strong> el nombre de la misma persona, guardá la corrección.
              </span>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            <Button
              variant="outline"
              onClick={() => { setAvisoNombre(null); guardarApartamento() }}
              disabled={isLoading}
            >
              Es la misma persona, guardar
            </Button>
            <Button onClick={pasarEdicionACambio} disabled={isLoading}>
              <Repeat className="h-4 w-4 mr-2" />
              Es otra persona
            </Button>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Cambio de titular: archiva el perfil actual y crea uno nuevo */}
      <Dialog open={!!cambioActual} onOpenChange={(open) => !open && !isLoading && setCambioActual(null)}>
        <DialogContent className="max-w-md max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>
              Cambiar {cambioActual ? tipoOcupacionLabels[cambioActual.tipoOcupacion].toLowerCase() : ""} · Apto {cambioActual?.numero}
            </DialogTitle>
          </DialogHeader>
          {cambioActual && (
            <form onSubmit={handleCambioTitular} className="space-y-3">
              {cambioError && (
                <Alert variant="destructive">
                  <AlertCircle className="h-4 w-4" />
                  <AlertDescription>{cambioError}</AlertDescription>
                </Alert>
              )}

              <div className="rounded-lg border bg-slate-50 p-3 text-sm">
                <p className="text-xs text-slate-500">{tipoOcupacionLabels[cambioActual.tipoOcupacion]} actual (quedará archivado)</p>
                <p className="font-medium text-slate-800">{nombreCompleto(cambioActual)}</p>
                <p className="text-xs text-slate-500 mt-1">
                  Conserva todos sus movimientos y su saldo. Se puede ver con &quot;Ver archivados&quot;.
                </p>
                {Math.abs(saldos[cambioActual.id] || 0) > 0.005 && (
                  <p className={`text-xs mt-2 font-medium ${(saldos[cambioActual.id] || 0) > 0 ? "text-red-600" : "text-green-600"}`}>
                    Tiene saldo {(saldos[cambioActual.id] || 0) > 0 ? "deudor" : "a favor"} de {formatCurrency(Math.abs(saldos[cambioActual.id] || 0))}.
                    Conviene saldarlo antes del cambio: queda en el perfil archivado.
                  </p>
                )}
              </div>

              <p className="text-sm font-medium text-slate-700">Nuevo {tipoOcupacionLabels[cambioActual.tipoOcupacion].toLowerCase()}</p>
              <div className="grid grid-cols-2 gap-3">
                <div className="space-y-1">
                  <Label htmlFor="cambioNombre" className="text-xs">Nombre *</Label>
                  <Input id="cambioNombre" value={cambioForm.contactoNombre} onChange={(e) => setCambioForm({ ...cambioForm, contactoNombre: e.target.value })} className="h-9" autoFocus />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="cambioApellido" className="text-xs">Apellido</Label>
                  <Input id="cambioApellido" value={cambioForm.contactoApellido} onChange={(e) => setCambioForm({ ...cambioForm, contactoApellido: e.target.value })} className="h-9" />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="cambioCelular" className="text-xs">Celular</Label>
                  <Input id="cambioCelular" placeholder="099 123 456" value={cambioForm.contactoCelular} onChange={(e) => setCambioForm({ ...cambioForm, contactoCelular: e.target.value })} className="h-9" />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="cambioEmail" className="text-xs">Email</Label>
                  <Input id="cambioEmail" type="email" placeholder="ejemplo@correo.com" value={cambioForm.contactoEmail} onChange={(e) => setCambioForm({ ...cambioForm, contactoEmail: e.target.value })} className="h-9" />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="cambioGC" className="text-xs">Gastos Comunes</Label>
                  <Input id="cambioGC" type="number" min="0" step="0.01" value={cambioForm.gastosComunes} onChange={(e) => setCambioForm({ ...cambioForm, gastosComunes: e.target.value })} className="h-9" />
                </div>
                <div className="space-y-1">
                  <Label htmlFor="cambioFR" className="text-xs">Fondo de Reserva</Label>
                  <Input id="cambioFR" type="number" min="0" step="0.01" value={cambioForm.fondoReserva} onChange={(e) => setCambioForm({ ...cambioForm, fondoReserva: e.target.value })} className="h-9" />
                </div>
              </div>
              <div className="space-y-1">
                <Label htmlFor="cambioNotas" className="text-xs">Notas</Label>
                <Textarea id="cambioNotas" placeholder={cambioActual.tipoOcupacion === "PROPIETARIO" ? "Ej.: propietario desde diciembre 2026 (compraventa)" : "Ej.: inquilino desde diciembre 2026"} value={cambioForm.notas} onChange={(e) => setCambioForm({ ...cambioForm, notas: e.target.value })} className="min-h-[60px] resize-none" />
              </div>
              <p className="text-xs text-slate-500">
                Registrá el cambio <strong>antes de generar las transacciones del mes</strong>: los cargos se generan solo para los perfiles activos.
              </p>

              <div className="flex justify-end gap-2 pt-2">
                <Button type="button" variant="outline" size="sm" onClick={() => setCambioActual(null)} disabled={isLoading}>
                  Cancelar
                </Button>
                <Button type="submit" size="sm" disabled={isLoading}>
                  {isLoading ? "Guardando..." : "Archivar y crear nuevo"}
                </Button>
              </div>
            </form>
          )}
        </DialogContent>
      </Dialog>

      {/* Delete Confirmation Dialog */}
      <AlertDialog open={isDeleteDialogOpen} onOpenChange={setIsDeleteDialogOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {movimientosCount && movimientosCount > 0
                ? `El Apto ${selectedApartamento?.numero} (${selectedApartamento ? tipoOcupacionLabels[selectedApartamento.tipoOcupacion] : ""}) tiene movimientos`
                : "¿Eliminar perfil?"}
            </AlertDialogTitle>
            <AlertDialogDescription asChild>
              {movimientosCount === null ? (
                <span>Verificando movimientos asociados…</span>
              ) : movimientosCount > 0 ? (
                <span>
                  Este perfil tiene <strong>{movimientosCount}</strong> movimiento{movimientosCount === 1 ? "" : "s"} registrado{movimientosCount === 1 ? "" : "s"} (pagos / cargos).
                  <br /><br />
                  <strong>Recomendado:</strong> <strong>Archivar</strong> el perfil. Se oculta de las pantallas operativas (registro de pagos, importes, mensajes) pero conserva intacto su histórico y saldos. Es ideal cuando, por ejemplo, el inquilino se va y la unidad queda solo a nombre del propietario.
                  <br /><br />
                  Si en cambio lo <strong>eliminás definitivamente</strong>, esos movimientos quedarán <strong>sin asignar</strong> a la unidad (saldrán de su cuenta corriente). El nombre se conserva en el detalle de cobranzas gracias al registro histórico de cada pago.
                </span>
              ) : (
                <span>
                  Esta acción no se puede deshacer. Se eliminará permanentemente el perfil
                  del Apto {selectedApartamento?.numero}
                  {selectedApartamento ? ` (${tipoOcupacionLabels[selectedApartamento.tipoOcupacion]})` : ""}.
                </span>
              )}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancelar</AlertDialogCancel>
            {movimientosCount !== null && movimientosCount > 0 ? (
              <>
                <Button
                  variant="outline"
                  onClick={handleDelete}
                  disabled={isLoading}
                  className="border-red-300 text-red-600 hover:bg-red-50"
                >
                  {isLoading ? "Procesando..." : "Eliminar de todas formas"}
                </Button>
                <AlertDialogAction
                  onClick={(e) => { e.preventDefault(); handleArchivar() }}
                  disabled={isLoading}
                >
                  {isLoading ? "Archivando..." : "Archivar (recomendado)"}
                </AlertDialogAction>
              </>
            ) : (
              <AlertDialogAction
                onClick={handleDelete}
                disabled={isLoading || movimientosCount === null}
                className="bg-red-600 hover:bg-red-700"
              >
                {isLoading ? "Eliminando..." : "Eliminar"}
              </AlertDialogAction>
            )}
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Success Dialog - Modal de éxito */}
      <Dialog open={isSuccessDialogOpen} onOpenChange={setIsSuccessDialogOpen}>
        <DialogContent className="max-w-md">
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2 text-green-700">
              <CheckCircle2 className="h-6 w-6" />
              Transacciones Generadas
            </DialogTitle>
          </DialogHeader>
          <div className="py-4">
            <div className="bg-green-50 border border-green-200 rounded-lg p-4 mb-4">
              <p className="text-center text-2xl font-bold text-green-700">
                {successData?.creadas || 0}
              </p>
              <p className="text-center text-sm text-green-600">
                transacciones creadas
              </p>
            </div>
            <p className="text-slate-600 text-center">
              Se han generado los cargos de <strong>Gastos Comunes</strong> y <strong>Fondo de Reserva</strong> para <strong>{successData?.mes}</strong>.
            </p>
            <p className="text-slate-500 text-sm text-center mt-2">
              Las transacciones ya están disponibles en la sección de Transacciones.
            </p>
          </div>
          <div className="flex justify-center gap-2">
            <Button
              variant="outline"
              onClick={() => setIsSuccessDialogOpen(false)}
            >
              Cerrar
            </Button>
            <Button
              onClick={() => {
                setIsSuccessDialogOpen(false)
                router.push("/transacciones")
              }}
              className="bg-green-600 hover:bg-green-700"
            >
              <Receipt className="h-4 w-4 mr-2" />
              Ver Transacciones
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}
