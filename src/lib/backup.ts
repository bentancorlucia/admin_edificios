import { appDataDir, join, homeDir } from '@tauri-apps/api/path'
import { copyFile, exists, mkdir, readDir, readFile } from '@tauri-apps/plugin-fs'
import { platform } from '@tauri-apps/plugin-os'
import { open } from '@tauri-apps/plugin-dialog'
import { closeDatabase } from './database'

export interface BackupResult {
  success: boolean
  filePath?: string
  error?: string
  timestamp?: string
  // Adjuntos (carpeta "archivos" de la app) copiados en este respaldo / existentes en total
  archivosCopiados?: number
  archivosTotal?: number
  // La base se respaldó, pero hubo un problema con los adjuntos
  advertencia?: string
}

// Carpeta de adjuntos de la app (AppData/archivos). Se respalda en una carpeta con el
// mismo nombre dentro del destino del respaldo, junto a los backup_*.db.
const CARPETA_ARCHIVOS = 'archivos'

// Copia a destinoDir los archivos de origenDir que todavía no estén allí. Los adjuntos
// llevan un timestamp único en el nombre, así que un archivo con el mismo nombre ya es
// el mismo: nunca se sobrescribe ni se borra nada. Solo toma archivos del primer nivel
// (la subcarpeta "documentos" son copias temporales de documentos guardados en la base).
async function sincronizarArchivos(origenDir: string, destinoDir: string): Promise<{ copiados: number; total: number }> {
  if (!(await exists(origenDir))) return { copiados: 0, total: 0 }
  const entradas = (await readDir(origenDir)).filter((e) => e.isFile && e.name)
  if (entradas.length === 0) return { copiados: 0, total: 0 }
  if (!(await exists(destinoDir))) await mkdir(destinoDir, { recursive: true })
  let copiados = 0
  for (const entrada of entradas) {
    const destino = await join(destinoDir, entrada.name)
    if (await exists(destino)) continue
    await copyFile(await join(origenDir, entrada.name), destino)
    copiados++
  }
  return { copiados, total: entradas.length }
}

const carpetaDe = (ruta: string) => ruta.replace(/[\\/][^\\/]*$/, '')

export interface DriveStatus {
  detected: boolean
  path?: string
  backupFolder?: string
  checkedPaths?: { path: string; exists: boolean }[]
}

export async function getDatabasePath(): Promise<string> {
  const appData = await appDataDir()
  return await join(appData, 'database.db')
}

export async function createBackup(destinoPath: string): Promise<BackupResult> {
  try {
    const dbPath = await getDatabasePath()

    if (!(await exists(dbPath))) {
      return { success: false, error: 'No se encontró la base de datos' }
    }

    const now = new Date()
    const timestamp = now.toISOString().replace(/[:.]/g, '-')
    const fileName = `backup_${timestamp}.db`
    const destFile = await join(destinoPath, fileName)

    await copyFile(dbPath, destFile)

    // Adjuntos: si fallan, el respaldo de la base igual quedó hecho; se avisa aparte.
    let archivos = { copiados: 0, total: 0 }
    let advertencia: string | undefined
    try {
      archivos = await sincronizarArchivos(
        await join(await appDataDir(), CARPETA_ARCHIVOS),
        await join(destinoPath, CARPETA_ARCHIVOS)
      )
    } catch (error) {
      advertencia = `La base se respaldó, pero no se pudieron copiar los archivos adjuntos: ${String(error)}`
    }

    return {
      success: true,
      filePath: destFile,
      timestamp: now.toLocaleString('es-ES'),
      archivosCopiados: archivos.copiados,
      archivosTotal: archivos.total,
      advertencia,
    }
  } catch (error) {
    return { success: false, error: String(error) }
  }
}

export async function detectGoogleDrivePath(): Promise<string | null> {
  const os = platform()
  const home = await homeDir()

  if (os === 'windows') {
    // Google Drive Desktop puede montarse como unidad virtual (G:\, H:\, etc.)
    // Buscar en todas las letras de unidad comunes
    const driveLetters = ['G', 'H', 'D', 'E', 'F', 'I', 'J', 'K', 'L']
    for (const letter of driveLetters) {
      // Probar variantes de nombres (español e inglés)
      const variants = [
        `${letter}:\\Mi unidad`,
        `${letter}:\\My Drive`,
        `${letter}:\\`
      ]
      for (const variant of variants) {
        try {
          if (await exists(variant)) {
            // Verificar que es Google Drive buscando archivo .desktop.ini o estructura típica
            const desktopIni = `${variant}\\.shortcut-targets-by-id`
            const isGoogleDrive = await exists(desktopIni) || await exists(`${variant}\\..\\Shared drives`)
            if (isGoogleDrive || variant.includes('Mi unidad') || variant.includes('My Drive')) {
              return variant
            }
          }
        } catch {
          // Continuar si la unidad no existe
        }
      }
    }

    // También buscar en las rutas tradicionales del home
    const homePaths = [
      'Google Drive\\Mi unidad',
      'Google Drive\\My Drive',
      'Google Drive',
      'GoogleDrive\\Mi unidad',
      'GoogleDrive\\My Drive'
    ]
    for (const p of homePaths) {
      const fullPath = await join(home, p)
      if (await exists(fullPath)) return fullPath
    }
  }

  if (os === 'macos') {
    const cloudStorage = await join(home, 'Library/CloudStorage')
    if (await exists(cloudStorage)) {
      const entries = await readDir(cloudStorage)
      for (const entry of entries) {
        if (entry.name?.startsWith('GoogleDrive-')) {
          const drivePath = await join(cloudStorage, entry.name, 'Mi unidad')
          if (await exists(drivePath)) return drivePath
        }
      }
    }
  }

  return null
}

export async function getGoogleDriveBackupFolder(): Promise<string | null> {
  const drivePath = await detectGoogleDrivePath()
  if (!drivePath) return null

  const backupFolder = await join(drivePath, 'Admin Edificios Backups')
  if (!(await exists(backupFolder))) {
    await mkdir(backupFolder, { recursive: true })
  }

  return backupFolder
}

export async function checkGoogleDriveStatus(): Promise<DriveStatus> {
  const drivePath = await detectGoogleDrivePath()

  if (!drivePath) {
    return { detected: false }
  }

  const backupFolder = await getGoogleDriveBackupFolder()

  return {
    detected: true,
    path: drivePath,
    backupFolder: backupFolder || undefined
  }
}

// Función de diagnóstico para ver qué rutas se están verificando
export async function diagnosticGoogleDrivePaths(): Promise<{ path: string; exists: boolean }[]> {
  const os = platform()
  const home = await homeDir()
  const results: { path: string; exists: boolean }[] = []

  if (os === 'windows') {
    // Verificar unidades virtuales
    const driveLetters = ['G', 'H', 'D', 'E', 'F', 'I', 'J', 'K', 'L']
    for (const letter of driveLetters) {
      const variants = [
        `${letter}:\\Mi unidad`,
        `${letter}:\\My Drive`
      ]
      for (const variant of variants) {
        try {
          const pathExists = await exists(variant)
          results.push({ path: variant, exists: pathExists })
        } catch {
          results.push({ path: variant, exists: false })
        }
      }
    }

    // Verificar rutas en home
    const homePaths = [
      'Google Drive\\Mi unidad',
      'Google Drive\\My Drive',
      'Google Drive',
      'GoogleDrive\\Mi unidad',
      'GoogleDrive\\My Drive'
    ]
    for (const p of homePaths) {
      const fullPath = await join(home, p)
      try {
        const pathExists = await exists(fullPath)
        results.push({ path: fullPath, exists: pathExists })
      } catch {
        results.push({ path: fullPath, exists: false })
      }
    }
  }

  if (os === 'macos') {
    const cloudStorage = await join(home, 'Library/CloudStorage')
    results.push({ path: cloudStorage, exists: await exists(cloudStorage) })
  }

  return results
}

// Normalizar ruta para Windows (acepta / o \)
function normalizePath(path: string): string {
  // En Windows, convertir forward slashes a backslashes
  return path.replace(/\//g, '\\').replace(/\\+/g, '\\')
}

// Verificar si una ruta personalizada es válida
export async function verifyCustomPath(customPath: string): Promise<{ valid: boolean; normalizedPath: string; error?: string }> {
  try {
    const normalized = normalizePath(customPath.trim())
    const pathExists = await exists(normalized)
    if (!pathExists) {
      return {
        valid: false,
        normalizedPath: normalized,
        error: `La ruta no existe: ${normalized}`
      }
    }
    return { valid: true, normalizedPath: normalized }
  } catch (error) {
    return {
      valid: false,
      normalizedPath: customPath,
      error: `Error verificando ruta: ${String(error)}`
    }
  }
}

// Función para respaldar a una ruta personalizada
export async function backupToCustomPath(customPath: string): Promise<BackupResult> {
  try {
    const normalized = normalizePath(customPath.trim())

    const verification = await verifyCustomPath(normalized)
    if (!verification.valid) {
      return {
        success: false,
        error: verification.error || `La ruta no existe: ${normalized}`
      }
    }

    return await createBackup(normalized)
  } catch (error) {
    return { success: false, error: `Error al respaldar: ${String(error)}` }
  }
}

// Abrir diálogo para seleccionar carpeta de respaldo
export async function selectBackupFolder(): Promise<string | null> {
  try {
    const selected = await open({
      directory: true,
      multiple: false,
      title: 'Seleccionar carpeta de respaldo'
    })
    return selected as string | null
  } catch (error) {
    console.error('Error selecting folder:', error)
    return null
  }
}

// Respaldar a carpeta seleccionada por el usuario
export async function backupToSelectedFolder(folderPath: string): Promise<BackupResult> {
  try {
    if (!folderPath) {
      return { success: false, error: 'No se seleccionó ninguna carpeta' }
    }
    return await createBackup(folderPath)
  } catch (error) {
    return { success: false, error: `Error al respaldar: ${String(error)}` }
  }
}

export async function backupToGoogleDrive(): Promise<BackupResult> {
  const folder = await getGoogleDriveBackupFolder()
  if (!folder) {
    return {
      success: false,
      error: 'Google Drive Desktop no detectado. Instálalo y vuelve a intentar.'
    }
  }
  return await createBackup(folder)
}

// ============ RESTAURACIÓN ============

export interface RestoreResult {
  success: boolean
  error?: string
  restoredFrom?: string
  preRestoreBackupPath?: string
  // Adjuntos traídos desde la carpeta "archivos" que está junto al respaldo
  archivosRestaurados?: number
  advertencia?: string
}

const SQLITE_HEADER = "SQLite format 3 "

/**
 * Verifica que el archivo sea una base de datos SQLite válida
 * leyendo el header (primeros 16 bytes).
 */
export async function validateBackupFile(filePath: string): Promise<{ valid: boolean; error?: string }> {
  try {
    if (!(await exists(filePath))) {
      return { valid: false, error: 'El archivo no existe' }
    }

    const data = await readFile(filePath)
    if (data.length < 16) {
      return { valid: false, error: 'Archivo demasiado pequeño para ser una base de datos' }
    }

    // Compare first 16 bytes con "SQLite format 3\0"
    for (let i = 0; i < 16; i++) {
      if (data[i] !== SQLITE_HEADER.charCodeAt(i)) {
        return { valid: false, error: 'El archivo no es una base de datos SQLite válida' }
      }
    }

    return { valid: true }
  } catch (error) {
    return { valid: false, error: `Error al leer el archivo: ${String(error)}` }
  }
}

/**
 * Abre un diálogo para que el usuario seleccione un archivo .db a restaurar.
 */
export async function selectBackupFile(): Promise<string | null> {
  try {
    const selected = await open({
      multiple: false,
      title: 'Seleccionar archivo de respaldo (.db)',
      filters: [
        { name: 'Base de datos', extensions: ['db'] },
        { name: 'Todos los archivos', extensions: ['*'] },
      ],
    })
    return selected as string | null
  } catch (error) {
    console.error('Error seleccionando archivo:', error)
    return null
  }
}

/**
 * Restaura la DB desde un archivo backup.
 * - Valida header SQLite del archivo origen.
 * - Crea un backup automático "pre-restore" de la DB actual.
 * - Cierra la conexión SQLite y sobrescribe la DB con el archivo origen.
 * - El llamante debe reiniciar la app para que tome la nueva DB.
 */
export async function restoreBackup(sourcePath: string): Promise<RestoreResult> {
  try {
    // 1. Validar header
    const validation = await validateBackupFile(sourcePath)
    if (!validation.valid) {
      return { success: false, error: validation.error }
    }

    const dbPath = await getDatabasePath()
    const appData = await appDataDir()

    // 2. Backup automático "pre-restore" de la DB actual (si existe)
    let preRestoreBackupPath: string | undefined
    if (await exists(dbPath)) {
      const ts = new Date().toISOString().replace(/[:.]/g, '-')
      preRestoreBackupPath = await join(appData, `database_pre_restore_${ts}.db`)
      await copyFile(dbPath, preRestoreBackupPath)
    }

    // 3. Cerrar la conexión SQLite antes de sobrescribir el archivo
    try {
      await closeDatabase()
    } catch (e) {
      console.warn('Error cerrando DB antes de restaurar (puede ser ignorable):', e)
    }
    // Pequeña espera para que SQLite suelte el lock en Windows
    await new Promise((r) => setTimeout(r, 200))

    // 4. Sobrescribir la DB con el archivo origen
    await copyFile(sourcePath, dbPath)

    // 5. Traer los adjuntos que falten desde la carpeta "archivos" junto al respaldo.
    //    No se sobrescribe ni se borra ningún adjunto existente.
    let archivosRestaurados = 0
    let advertencia: string | undefined
    try {
      const origenArchivos = await join(carpetaDe(sourcePath), CARPETA_ARCHIVOS)
      archivosRestaurados = (await sincronizarArchivos(origenArchivos, await join(appData, CARPETA_ARCHIVOS))).copiados
    } catch (error) {
      advertencia = `La base se restauró, pero no se pudieron recuperar los archivos adjuntos: ${String(error)}`
    }

    return {
      success: true,
      restoredFrom: sourcePath,
      preRestoreBackupPath,
      archivosRestaurados,
      advertencia,
    }
  } catch (error) {
    return { success: false, error: `Error al restaurar: ${String(error)}` }
  }
}

export async function getBackupHistory(folderPath: string): Promise<{ name: string; date: Date }[]> {
  try {
    if (!(await exists(folderPath))) {
      return []
    }

    const entries = await readDir(folderPath)
    const backups = entries
      .filter(entry => entry.name?.startsWith('backup_') && entry.name?.endsWith('.db'))
      .map(entry => {
        const timestampMatch = entry.name?.match(/backup_(\d{4}-\d{2}-\d{2}T\d{2}-\d{2}-\d{2})/)
        let date = new Date()
        if (timestampMatch) {
          const isoString = timestampMatch[1].replace(/-/g, (match, offset) => {
            if (offset === 4 || offset === 7) return '-'
            if (offset === 13 || offset === 16) return ':'
            return match
          })
          date = new Date(isoString.slice(0, 10) + 'T' + isoString.slice(11).replace(/-/g, ':'))
        }
        return { name: entry.name || '', date }
      })
      .sort((a, b) => b.date.getTime() - a.date.getTime())

    return backups
  } catch {
    return []
  }
}
