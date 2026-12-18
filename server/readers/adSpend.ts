import path from 'node:path'
import type { Readable } from 'node:stream'
import { findSheet, openWorkbook } from './zip'
import { loadSharedStrings } from './sharedStrings'
import { streamSheetRows, type SheetRow } from './sheetStream'
import { normalizePlatform, parseMoney, toText } from '../util/numbers'

export interface AdSpendData {
  /** 平台 → 消耗合计 */
  byPlatform: Record<string, number>
  /** 平台 → 产品 → 消耗合计 */
  byProduct: Record<string, Record<string, number>>
  rows: number
  warnings: string[]
  sourceFile: string
}

/**
 * 读取月消耗表「汇总」页：按表头自动定位「电商平台」「消耗」「产品」列。
 * 兼容 10 月格式（L=电商平台、H=消耗、F=产品）与 11 月格式（M=电商平台、H=消耗、F=产品）及后续列位调整。
 */
export async function readAdSpend(filePath: string): Promise<AdSpendData> {
  const workbook = await openWorkbook(filePath)
  const sheet = await findSheet(workbook, '汇总')
  const sharedEntry = workbook.entry('xl/sharedStrings.xml')
  const sharedStrings = sharedEntry ? await loadSharedStrings(sharedEntry.stream()) : []

  const result: AdSpendData = { byPlatform: {}, byProduct: {}, rows: 0, warnings: [], sourceFile: path.basename(filePath) }
  let headerRow = 0
  let platformLetter = ''
  let spendLetter = ''
  let productLetter = ''
  let fatal: Error | null = null
  let streamRef: Readable | null = null

  const entry = workbook.entry(sheet.path)
  if (!entry) throw new Error(`未找到 Sheet XML：${sheet.path}`)

  const handleRow = (row: SheetRow) => {
    if (!headerRow) {
      for (const [letter, value] of Object.entries(row.cells)) {
        const text = toText(value)
        if (!platformLetter && text === '电商平台') platformLetter = letter
        if (!spendLetter && text === '消耗') spendLetter = letter
        if (!productLetter && text === '产品') productLetter = letter
      }
      if (platformLetter && spendLetter) {
        headerRow = row.row
        return
      }
      if (row.row > 8) {
        fatal = new Error('月消耗表「汇总」页表头异常（未找到「电商平台」与「消耗」列）')
        streamRef?.destroy(fatal)
      }
      return
    }

    const rawPlatform = toText(row.cells[platformLetter] ?? '')
    if (!rawPlatform) return
    const platform = normalizePlatform(rawPlatform)
    const spend = parseMoney(row.cells[spendLetter] ?? '')
    const product = productLetter ? toText(row.cells[productLetter] ?? '') : ''
    result.rows += 1
    result.byPlatform[platform] = (result.byPlatform[platform] ?? 0) + spend
    if (product) {
      const bucket = (result.byProduct[platform] ??= {})
      bucket[product] = (bucket[product] ?? 0) + spend
    }
  }

  const source = entry.stream()
  streamRef = source
  try {
    await streamSheetRows(source, { sharedStrings, onRow: handleRow })
  } catch (error) {
    if (fatal) throw fatal
    throw error
  }
  if (fatal) throw fatal
  if (!headerRow) throw new Error('月消耗表「汇总」页表头异常（未找到「电商平台」与「消耗」列）')

  return result
}
