import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import ExcelJS from 'exceljs'
import { afterEach, describe, expect, it } from 'vitest'
import { readAdSpend } from '../../server/readers/adSpend'

const tempDirs: string[] = []

async function writeAdWorkbook(header: Record<string, string>, rows: Array<Record<string, string | number>>) {
  const root = await mkdtemp(path.join(tmpdir(), 'profit-ad-'))
  tempDirs.push(root)
  const filePath = path.join(root, 'ad.xlsx')
  const workbook = new ExcelJS.Workbook()
  const sheet = workbook.addWorksheet('汇总')
  for (const [letter, value] of Object.entries(header)) sheet.getCell(`${letter}1`).value = value
  rows.forEach((row, index) => {
    for (const [letter, value] of Object.entries(row)) sheet.getCell(`${letter}${index + 2}`).value = value
  })
  await workbook.xlsx.writeFile(filePath)
  return filePath
}

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

describe('月消耗表表头自适应', () => {
  it('10 月格式：L=电商平台、H=消耗、F=产品', async () => {
    const filePath = await writeAdWorkbook(
      { F: '产品', H: '消耗', L: '电商平台' },
      [
        { F: 'A款', H: 100, L: '抖音' },
        { F: 'B款', H: 50.5, L: '快手' },
        { F: 'C款', H: 20, L: '抖音' },
        { F: '无平台', H: 999, L: '' },
      ],
    )
    const result = await readAdSpend(filePath)
    expect(result.rows).toBe(3)
    expect(result.byPlatform['抖音']).toBeCloseTo(120)
    expect(result.byPlatform['快手']).toBeCloseTo(50.5)
    expect(result.byProduct['抖音']['A款']).toBeCloseTo(100)
  })

  it('11 月格式：电商平台列右移到 M，仍按表头正确识别', async () => {
    const filePath = await writeAdWorkbook(
      { C: '截止日期', F: '产品', H: '消耗', K: '成交金额', L: 'ROI', M: '电商平台', N: '投放平台' },
      [
        { C: '2026.11.01-2026.11.30', F: 'A款', H: 5878.13, K: 12795, L: 2.18, M: '抖音' },
        { C: '2026.11.01-2026.11.30', F: 'B款', H: 200, M: '视频号' },
        { C: '2026.11.01-2026.11.30', F: 'C款', H: 88, M: '抖音' },
      ],
    )
    const result = await readAdSpend(filePath)
    expect(result.rows).toBe(3)
    expect(result.byPlatform['抖音']).toBeCloseTo(5966.13)
    expect(result.byPlatform['视频号']).toBeCloseTo(200)
    expect(result.byProduct['抖音']['A款']).toBeCloseTo(5878.13)
  })

  it('找不到关键列时报错', async () => {
    const filePath = await writeAdWorkbook({ A: '随便', B: '别的' }, [{ A: 'x', B: 'y' }])
    await expect(readAdSpend(filePath)).rejects.toThrow('表头异常')
  })
})
