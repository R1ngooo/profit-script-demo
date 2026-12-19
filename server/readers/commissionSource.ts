import { readdir } from 'node:fs/promises'
import path from 'node:path'
import { listSheets, openWorkbook, readEntryText } from './zip'
import { loadSharedStrings } from './sharedStrings'
import { streamSheetRows, type SheetRow } from './sheetStream'
import { normalizePlatform, parseMoney, platformFromFileName, toText } from '../util/numbers'
import { isIgnoredSourceName } from '../util/sourceFilter'
import { SELF_OPERATED_KEYWORD } from '../../shared/types'

export type CommissionMode = 'line' | 'order'

export interface CommissionRecord {
  /** 平台（从文件/目录名识别） */
  platform: string
  orderNo: string
  /** line 模式：订单明细行的 SKU；order 模式为空 */
  sku: string
  amount: number
  mode: CommissionMode
  /** 费用类型：精选联盟「佣金类型」/ 视频号「带货费用类型」/ 快手为空 */
  feeType: string
  /** 达人名称（主要名称字段，用于自营判定与展示） */
  name: string
  /** 达人名称含「洋奢」→ 自营，不计入外部达人/团长费用 */
  selfOperated: boolean
  /** 实际佣金/实际费用（仅作参考，不参与毛利） */
  actualAmount: number
  sourceFile: string
  sheet: string
}

export interface LeaderFeeRecord {
  platform: string
  orderNo: string
  /** 预估服务费收入（计入毛利口径） */
  amount: number
  /** 实际服务费收入（仅作参考，不参与毛利） */
  actualAmount: number
  /** 团长机构（出单机构 / 团长昵称） */
  name: string
  /** 团长机构名称含「洋奢」→ 自营，不计入外部费用 */
  selfOperated: boolean
  /** 计划类型（如「团长招商计划」） */
  feeType: string
  sourceFile: string
  sheet: string
}

export interface CommissionFileData {
  sourceFile: string
  sheets: string[]
  ignoredSheets: string[]
  rows: number
  records: CommissionRecord[]
  leaderRecords: LeaderFeeRecord[]
  warnings: string[]
}

const COMMISSION_DIR_PATTERN = /商务订单|商务订单表/

async function walkXlsx(dir: string): Promise<string[]> {
  const result: string[] = []
  let entries
  try {
    entries = await readdir(dir, { withFileTypes: true })
  } catch {
    return result
  }
  for (const entry of entries) {
    const fullPath = path.join(dir, entry.name)
    if (entry.isDirectory()) {
      // 退样表与「历史数据」文件夹不参与达人佣金匹配
      if (entry.name.includes('退样') || isIgnoredSourceName(entry.name)) continue
      result.push(...(await walkXlsx(fullPath)))
    } else if (
      entry.isFile() &&
      /\.xlsx$/i.test(entry.name) &&
      !entry.name.startsWith('~$') &&
      !isIgnoredSourceName(entry.name)
    ) {
      result.push(fullPath)
    }
  }
  return result
}

/** 在源文件目录下寻找「商务订单」目录（如 9月份商务订单），返回其中所有 xlsx */
export async function discoverCommissionFiles(excelDir: string): Promise<string[]> {
  let entries
  try {
    entries = await readdir(excelDir, { withFileTypes: true })
  } catch {
    return []
  }

  const dirs = entries
    .filter(
      (entry) =>
        entry.isDirectory() && COMMISSION_DIR_PATTERN.test(entry.name) && !isIgnoredSourceName(entry.name),
    )
    .map((entry) => path.join(excelDir, entry.name))
  const files: string[] = []
  for (const dir of dirs) files.push(...(await walkXlsx(dir)))
  // 顶层（更浅）的汇总文件优先：排序后再做去重，保证覆盖且不重复
  return files.sort((a, b) => {
    const depthA = a.split(path.sep).length
    const depthB = b.split(path.sep).length
    return depthA - depthB || a.localeCompare(b)
  })
}

export function platformFromPath(relativePath: string): string {
  const text = relativePath.replace(/\\/g, '/')
  const fromFile = platformFromFileName(text)
  if (fromFile) return fromFile
  if (text.includes('精选联盟')) return '抖音'
  if (text.includes('淘宝')) return '天猫'
  // 新导入的商务订单用「微信订单总表」命名，对应视频号
  if (text.includes('微信')) return '视频号'
  return ''
}

interface HeaderMap {
  headerRow: number
  columns: Map<string, string>
}

function buildHeaderMap(row: SheetRow): HeaderMap {
  const columns = new Map<string, string>()
  for (const [letter, value] of Object.entries(row.cells)) {
    const text = toText(value)
    if (text) columns.set(text, letter)
  }
  return { headerRow: row.row, columns }
}

function findColumn(map: Map<string, string>, names: string[]): string {
  for (const name of names) {
    const letter = map.get(name)
    if (letter) return letter
  }
  return ''
}

type SheetKind = 'commission-order' | 'commission-line' | 'leader-fee' | 'order-detail' | 'unknown'

interface SheetPlan {
  kind: SheetKind
  platform: string
  orderCol: string
  amountCol: string
  altAmountCol: string
  skuCol: string
  /** 达人名称 / 团长机构列（用于自营判定与展示） */
  nameCols: string[]
  /** 费用类型列（佣金类型 / 带货费用类型 / 计划类型） */
  typeCol: string
  /** 实际金额列（仅参考） */
  actualAmountCol: string
}

function planSheet(header: Map<string, string>, platform: string): SheetPlan | null {
  const orderIdCol = findColumn(header, ['订单id', '订单ID'])
  const estimateCommissionCol = findColumn(header, ['预估佣金支出'])
  const actualCommissionCol = findColumn(header, ['实际佣金支出'])
  const estimateLeaderCol = findColumn(header, ['预估服务费收入'])
  const actualLeaderCol = findColumn(header, ['实际服务费收入'])
  const orderNoCol = findColumn(header, ['订单号', '子订单编号', '主订单编号'])
  const ksCommissionCol = findColumn(header, ['预估推广佣金'])
  const vsCommissionCol = findColumn(header, ['带货费用'])
  const pickCols = (names: string[]) => names.map((name) => findColumn(header, [name])).filter(Boolean)

  if (orderIdCol && (estimateCommissionCol || actualCommissionCol)) {
    return {
      kind: 'commission-order',
      platform,
      orderCol: orderIdCol,
      amountCol: estimateCommissionCol || actualCommissionCol,
      altAmountCol: actualCommissionCol && estimateCommissionCol ? actualCommissionCol : '',
      skuCol: '',
      nameCols: pickCols(['作者账号', '抖音/火山号']),
      typeCol: findColumn(header, ['佣金类型']),
      actualAmountCol: estimateCommissionCol && actualCommissionCol ? actualCommissionCol : '',
    }
  }
  if (orderIdCol && (estimateLeaderCol || actualLeaderCol)) {
    return {
      kind: 'leader-fee',
      platform,
      orderCol: orderIdCol,
      amountCol: estimateLeaderCol || actualLeaderCol,
      altAmountCol: '',
      skuCol: '',
      nameCols: pickCols(['出单机构']),
      typeCol: findColumn(header, ['计划类型']),
      actualAmountCol: estimateLeaderCol && actualLeaderCol ? actualLeaderCol : '',
    }
  }
  if (orderNoCol && ksCommissionCol) {
    return {
      kind: 'commission-line',
      platform,
      orderCol: orderNoCol,
      amountCol: ksCommissionCol,
      altAmountCol: '',
      skuCol: findColumn(header, ['SKU编码', '商家SKU编码', '商家编码']),
      nameCols: pickCols(['CPS达人昵称', '团长昵称', '授权推广者昵称']),
      typeCol: '',
      actualAmountCol: '',
    }
  }
  if (orderNoCol && vsCommissionCol) {
    return {
      kind: 'commission-line',
      platform,
      orderCol: orderNoCol,
      amountCol: vsCommissionCol,
      altAmountCol: '',
      skuCol: findColumn(header, ['SKU编码(自定义)', 'SKU编码', '商品编码(自定义)']),
      nameCols: pickCols(['带货账号昵称']),
      typeCol: findColumn(header, ['带货费用类型']),
      actualAmountCol: '',
    }
  }
  if (orderNoCol) {
    return {
      kind: 'order-detail',
      platform,
      orderCol: orderNoCol,
      amountCol: '',
      altAmountCol: '',
      skuCol: '',
      nameCols: [],
      typeCol: '',
      actualAmountCol: '',
    }
  }
  return null
}

/**
 * 读取单个商务订单文件：自动识别
 * ① 精选联盟「达人订单」（订单级佣金）② 快手/视频号订单明细中的佣金列（行级佣金）
 * ③ 团长订单（团长服务费，仅记录不计入达人佣金）④ 纯订单明细（忽略）
 */
export async function readCommissionFile(filePath: string, baseDir?: string): Promise<CommissionFileData> {
  const relativePath = path.relative(baseDir ?? process.cwd(), filePath)
  const platform = normalizePlatform(platformFromPath(relativePath))
  const sourceFile = path.basename(filePath)
  const result: CommissionFileData = {
    sourceFile,
    sheets: [],
    ignoredSheets: [],
    rows: 0,
    records: [],
    leaderRecords: [],
    warnings: [],
  }

  const workbook = await openWorkbook(filePath)
  const sheets = await listSheets(workbook)
  const sharedEntry = workbook.entry('xl/sharedStrings.xml')
  const sharedStrings = sharedEntry ? await loadSharedStrings(sharedEntry.stream()) : []

  let header: HeaderMap | null = null
  let plan: SheetPlan | null = null

  for (const sheet of sheets) {
    const entry = workbook.entry(sheet.path)
    if (!entry) continue
    header = null
    plan = null
    let fatal: Error | null = null
    try {
      await streamSheetRows(entry.stream(), {
        sharedStrings,
        onRow: (row) => {
          const nonEmpty = Object.keys(row.cells).length
          if (nonEmpty === 0) return
          if (!header) {
            if (nonEmpty < 3) return
            header = buildHeaderMap(row)
            plan = planSheet(header.columns, platform)
            if (plan && plan.kind !== 'order-detail' && plan.kind !== 'unknown') {
              result.sheets.push(sheet.name)
            } else {
              result.ignoredSheets.push(sheet.name)
            }
            return
          }
          if (!plan || plan.kind === 'order-detail' || plan.kind === 'unknown') return
          const cell = (letter: string) => (letter ? (row.cells[letter] ?? '') : '')
          const orderNo = toText(cell(plan.orderCol))
          if (!orderNo) return
          let amount = parseMoney(cell(plan.amountCol))
          if (amount === 0 && plan.altAmountCol) amount = parseMoney(cell(plan.altAmountCol))
          const names = plan.nameCols.map((letter) => toText(cell(letter))).filter(Boolean)
          const name = names[0] ?? ''
          const selfOperated = names.some((value) => value.includes(SELF_OPERATED_KEYWORD))
          const feeType = plan.typeCol ? toText(cell(plan.typeCol)) : ''
          const actualAmount = plan.actualAmountCol ? parseMoney(cell(plan.actualAmountCol)) : 0
          result.rows += 1
          if (plan.kind === 'leader-fee') {
            result.leaderRecords.push({
              platform,
              orderNo,
              amount,
              actualAmount,
              name,
              selfOperated,
              feeType,
              sourceFile,
              sheet: sheet.name,
            })
            return
          }
          const sku = plan.skuCol ? toText(cell(plan.skuCol)) : ''
          if (amount <= 0) return
          result.records.push({
            platform,
            orderNo,
            sku,
            amount,
            mode: plan.kind === 'commission-order' ? 'order' : 'line',
            feeType,
            name,
            selfOperated,
            actualAmount,
            sourceFile,
            sheet: sheet.name,
          })
        },
      })
    } catch (error) {
      if (fatal) throw fatal
      result.warnings.push(`「${sheet.name}」页读取失败：${(error as Error).message}`)
    }
  }

  if (!platform) {
    result.warnings.push('未能从文件名/路径识别平台，佣金记录将无法匹配订单')
  }
  return result
}
