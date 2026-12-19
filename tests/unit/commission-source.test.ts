import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import path from 'node:path'
import ExcelJS from 'exceljs'
import { afterEach, describe, expect, it } from 'vitest'
import { readCommissionFile } from '../../server/readers/commissionSource'

const tempDirs: string[] = []

afterEach(async () => {
  for (const dir of tempDirs.splice(0)) await rm(dir, { recursive: true, force: true })
})

async function writeWorkbook(
  fileName: string,
  sheets: Array<{ name: string; header: Record<string, string>; rows: Array<Record<string, string | number>> }>,
) {
  const root = await mkdtemp(path.join(tmpdir(), 'profit-commission-'))
  tempDirs.push(root)
  const filePath = path.join(root, fileName)
  const workbook = new ExcelJS.Workbook()
  for (const item of sheets) {
    const sheet = workbook.addWorksheet(item.name)
    for (const [letter, value] of Object.entries(item.header)) sheet.getCell(`${letter}1`).value = value
    item.rows.forEach((row, index) => {
      for (const [letter, value] of Object.entries(row)) sheet.getCell(`${letter}${index + 2}`).value = value
    })
  }
  await workbook.xlsx.writeFile(filePath)
  return filePath
}

describe('商务订单费用归属解析', () => {
  it('抖音：达人名称 / 团长机构含「洋奢」判定为自营，并读取类型与实际金额', async () => {
    const file = await writeWorkbook('精选联盟订单.xlsx', [
      {
        name: '达人订单',
        header: {
          A: '订单id',
          E: '作者账号',
          F: '抖音/火山号',
          I: '预估佣金支出',
          N: '实际佣金支出',
          AU: '佣金类型',
        },
        rows: [
          { A: 'D1', E: '洋奢自营账号', F: '123', I: 10, N: 4, AU: '招商团长' },
          { A: 'D2', E: '外部达人', F: '456', I: 20, N: 8, AU: '指定达人佣金' },
        ],
      },
      {
        name: '团长订单',
        header: {
          A: '订单id',
          G: '出单机构',
          J: '预估服务费收入',
          L: '实际服务费收入',
          AC: '计划类型',
        },
        rows: [
          { A: 'D1', G: '外部机构', J: 5, L: 2, AC: '团长招商计划' },
          { A: 'D2', G: '洋奢自营机构', J: 20, L: 0, AC: '团长招商计划' },
        ],
      },
    ])
    const result = await readCommissionFile(file)
    expect(result.records).toHaveLength(2)
    expect(result.records[0]).toMatchObject({
      platform: '抖音',
      orderNo: 'D1',
      amount: 10,
      actualAmount: 4,
      feeType: '招商团长',
      name: '洋奢自营账号',
      selfOperated: true,
      mode: 'order',
    })
    expect(result.records[1]).toMatchObject({ orderNo: 'D2', amount: 20, name: '外部达人', selfOperated: false })
    expect(result.leaderRecords).toHaveLength(2)
    expect(result.leaderRecords[0]).toMatchObject({
      platform: '抖音',
      orderNo: 'D1',
      amount: 5,
      actualAmount: 2,
      name: '外部机构',
      selfOperated: false,
      feeType: '团长招商计划',
    })
    expect(result.leaderRecords[1]).toMatchObject({ orderNo: 'D2', amount: 20, name: '洋奢自营机构', selfOperated: true })
  })

  it('视频号带货费用按带货账号昵称判定自营，并记录费用类型', async () => {
    const file = await writeWorkbook('视频号订单.xlsx', [
      {
        name: 'Sheet1',
        header: {
          B: '订单号',
          AP: '带货账号昵称',
          AR: '带货费用渠道',
          AS: '带货费用类型',
          AT: '带货费用',
          BE: 'SKU编码(自定义)',
        },
        rows: [
          { B: 'V1', AP: '洋奢自营号', AR: '达人佣金', AS: '预估佣金', AT: 9.98, BE: 'SKU-V' },
          { B: 'V2', AP: '外部达人', AR: '达人佣金', AS: '佣金', AT: 3.5, BE: 'SKU-V' },
        ],
      },
    ])
    const result = await readCommissionFile(file)
    expect(result.records).toHaveLength(2)
    expect(result.records[0]).toMatchObject({
      platform: '视频号',
      orderNo: 'V1',
      sku: 'SKU-V',
      amount: 9.98,
      feeType: '预估佣金',
      name: '洋奢自营号',
      selfOperated: true,
      mode: 'line',
    })
    expect(result.records[1]).toMatchObject({ orderNo: 'V2', feeType: '佣金', selfOperated: false })
  })

  it('快手预估推广佣金：CPS达人昵称或团长昵称含「洋奢」即视为自营', async () => {
    const file = await writeWorkbook('快手订单.xlsx', [
      {
        name: 'Sheet1',
        header: {
          B: '订单号',
          AF: 'SKU编码',
          AJ: 'CPS达人昵称',
          AK: '预估推广佣金',
          AN: '团长昵称',
        },
        rows: [
          { B: 'K1', AF: 'SKU-K', AJ: '外部达人', AK: 3, AN: '洋奢自营机构' },
          { B: 'K2', AF: 'SKU-K', AJ: '外部达人', AK: 4, AN: '外部机构' },
        ],
      },
    ])
    const result = await readCommissionFile(file)
    expect(result.records).toHaveLength(2)
    expect(result.records[0]).toMatchObject({
      platform: '快手',
      orderNo: 'K1',
      sku: 'SKU-K',
      amount: 3,
      name: '外部达人',
      selfOperated: true,
      mode: 'line',
    })
    expect(result.records[1]).toMatchObject({ orderNo: 'K2', amount: 4, selfOperated: false })
  })
})
