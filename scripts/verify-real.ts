/**
 * 真实数据回归校验：跑完整解析 + 计算管线，并断言与基线一致。
 * 用法：
 *   npm run verify:real            # 有缓存时读缓存
 *   npm run verify:real -- --force # 强制重新解析（首次约 2~3 分钟）
 */
import path from 'node:path'
import { ConfigStore, defaultConfig } from '../server/config/store'
import { DatasetService } from '../server/pipeline/dataset'
import { computeSummary } from '../server/pipeline/compute'

const root = process.cwd()
const force = process.argv.includes('--force')
const configStore = new ConfigStore(path.join(root, 'data'))
const service = new DatasetService(path.join(root, 'excel'), path.join(root, 'data'), configStore)

const startedAt = Date.now()
const dataset = await service.ensure(force)
// 回归基线使用默认配置（人工费用为 0、无补录成本、无归类覆盖），避免依赖本机已保存参数
const config = defaultConfig(service.platformNames())
const summary = computeSummary(dataset, config)

const format = (value: number) => value.toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })

console.log(`解析用时：${((Date.now() - startedAt) / 1000).toFixed(1)}s（cached=${dataset.cached}）`)
console.log(`订单行：${dataset.orders.length}`)
for (const pnl of summary.platforms) {
  console.log(
    [
      pnl.platform.padEnd(4, ' '),
      `结算额 ${format(pnl.settledSales)}`,
      `退款额 ${format(pnl.refundSales)}`,
      `结算件数 ${pnl.settledQty}`,
      `成本 ${format(pnl.productCost)}`,
      `达人佣金 ${format(pnl.commission)}`,
      `广告费 ${format(pnl.adSpend)}`,
      `毛利 ${format(pnl.grossProfit)}`,
    ].join(' | '),
  )
}
console.log(
  `合计 结算额 ${format(summary.totals.settledSales)} | 成本 ${format(summary.totals.productCost)} | 达人佣金 ${format(
    summary.totals.commission,
  )} | 团长服务费 ${format(summary.totals.leaderFee)} | 广告费 ${format(summary.totals.adSpend)} | 毛利 ${format(
    summary.totals.grossProfit,
  )}`,
)
console.log(`状态组合：${summary.statusPairs.length}；缺失成本 SKU：${summary.missingCosts.length}`)
console.log(
  `达人佣金（外部）：记录 ${summary.commission.totalRecords} 条 / 总额 ${format(
    summary.commission.totalAmount,
  )}，计入毛利 ${format(summary.commission.matchedAmount)}（${summary.commission.matchedRecords} 条）`,
)
console.log(
  `佣金匹配：退款不计 ${format(summary.commission.refundAmount)}；未匹配 ${format(
    summary.commission.unmatchedAmount,
  )}；重复去重 ${summary.commission.dedupeRecords} 条 / ${format(
    summary.commission.dedupeAmount,
  )}；自营 ${summary.commission.selfOperatedRecords + summary.commission.leaderFeeSelfRecords} 条`,
)
console.log(
  `团长服务费（外部）：记录 ${summary.commission.leaderFeeRecords} 条 / 总额 ${format(
    summary.commission.leaderFeeTotal,
  )}，计入毛利 ${format(summary.commission.leaderFeeCountedAmount)}（${summary.commission.leaderFeeCountedRecords} 条）`,
)
for (const warning of summary.warnings) console.log(`! ${warning}`)

let failed = 0
function expect(name: string, actual: number, expected: number, tolerance = 0.02) {
  const ok = Math.abs(actual - expected) <= tolerance
  if (!ok) failed += 1
  console.log(`${ok ? '✓' : '✗'} ${name}: ${actual} (期望 ${expected} ±${tolerance})`)
}

const byPlatform = new Map(summary.platforms.map((pnl) => [pnl.platform, pnl]))

expect('订单行数', dataset.orders.length, 656227, 0)
expect('历史数据文件数（应为 0）', dataset.files.filter((file) => file.path.includes('历史数据')).length, 0, 0)
expect(
  '历史数据忽略提示',
  summary.warnings.some((warning) => warning.includes('已忽略「历史数据」文件夹')) ? 1 : 0,
  1,
  0,
)
expect('平台数', summary.platforms.length, 7, 0)
expect('状态组合数', summary.statusPairs.length, 100, 0)
expect('缺失成本 SKU 数', summary.missingCosts.length, 166, 0)
expect('月消耗表文件数', dataset.files.filter((file) => file.kind === 'ad').length, 1, 0)
expect(
  '商务订单非当期提示（应为 0）',
  summary.warnings.some((warning) => warning.includes('全部未能匹配到本期订单')) ? 1 : 0,
  0,
  0,
)
expect(
  '团长服务费非当期提示（应为 0）',
  summary.warnings.some((warning) => warning.includes('团长服务费记录全部未能匹配')) ? 1 : 0,
  0,
  0,
)
expect('达人佣金自营条数', summary.commission.selfOperatedRecords, 0, 0)
expect('团长服务费自营条数', summary.commission.leaderFeeSelfRecords, 0, 0)
expect('重复去重条数（11 月商务订单无金额相等重复）', summary.commission.dedupeRecords, 0, 0)
expect('重复去重金额', summary.commission.dedupeAmount, 0, 0.05)
expect('重复已结算冲减', summary.commission.dedupeMatchedAmount, 0, 0.05)

const PLATFORM_EXPECTATIONS: Array<{
  platform: string
  settled: number
  refund: number
  qty: number
  cost: number
  ad: number
  commission: number
  leaderFee: number
  gross: number
}> = [
  { platform: '快手', settled: 1816358.3, refund: 710166.3, qty: 25642, cost: 557349.25, ad: 944602.78, commission: 716.96, leaderFee: 0, gross: 313689.31 },
  { platform: '视频号', settled: 1800710.47, refund: 490554.79, qty: 28421, cost: 498002.97, ad: 885741.43, commission: 77110.67, leaderFee: 0, gross: 339855.4 },
  { platform: '抖音', settled: 16050381.12, refund: 8236571.35, qty: 293811, cost: 5320155.21, ad: 6880095.36, commission: 567836.68, leaderFee: 8753.83, gross: 3273540.04 },
  { platform: '天猫', settled: 4515614.09, refund: 96666.28, qty: 73325, cost: 1294556.27, ad: 2685384.4, commission: 0, leaderFee: 0, gross: 535673.42 },
  { platform: '拼多多', settled: 2545890.07, refund: 1339121.98, qty: 43507, cost: 838945.84, ad: 994937.76, commission: 0, leaderFee: 0, gross: 712006.47 },
  { platform: '京东', settled: 327403.6, refund: 50079.1, qty: 4689, cost: 91775.67, ad: 163533.27, commission: 0, leaderFee: 0, gross: 72094.66 },
  { platform: '小红书', settled: 27174, refund: 7909.9, qty: 475, cost: 8663.04, ad: 9371.23, commission: 0, leaderFee: 0, gross: 9139.73 },
]

for (const item of PLATFORM_EXPECTATIONS) {
  const pnl = byPlatform.get(item.platform)
  if (!pnl) {
    failed += 1
    console.log(`✗ 缺少平台 ${item.platform}`)
    continue
  }
  expect(`${item.platform} 预估结算金额`, pnl.settledSales, item.settled)
  expect(`${item.platform} 退款销售额`, pnl.refundSales, item.refund)
  expect(`${item.platform} 结算件数`, pnl.settledQty, item.qty, 0)
  expect(`${item.platform} 产品成本`, pnl.productCost, item.cost, 0.05)
  expect(`${item.platform} 广告费`, pnl.adSpend, item.ad)
  expect(`${item.platform} 达人佣金`, pnl.commission, item.commission, 0.05)
  expect(`${item.platform} 团长服务费`, pnl.leaderFee, item.leaderFee, 0.05)
  expect(`${item.platform} 粗算毛利`, pnl.grossProfit, item.gross, 0.1)
}

expect('合计预估结算金额', summary.totals.settledSales, 27083531.65)
expect('合计产品成本', summary.totals.productCost, 8609448.25, 0.1)
expect('合计达人佣金', summary.totals.commission, 645664.31, 0.05)
expect('合计团长服务费', summary.totals.leaderFee, 8753.83, 0.05)
expect('合计广告费', summary.totals.adSpend, 12563666.23, 0.05)
expect('合计毛利', summary.totals.grossProfit, 5255999.03, 0.1)
expect('佣金记录数', summary.commission.totalRecords, 58990, 0)
expect('佣金总额', summary.commission.totalAmount, 1073764.78, 0.05)
expect('佣金计入毛利条数', summary.commission.matchedRecords, 38957, 0)
expect('佣金计入毛利', summary.commission.matchedAmount, 645664.31, 0.05)
expect('佣金退款不计条数', summary.commission.refundRecords, 19999, 0)
expect('佣金退款不计', summary.commission.refundAmount, 427729.81, 0.05)
expect('佣金未匹配条数', summary.commission.unmatchedRecords, 34, 0)
expect('佣金未匹配金额', summary.commission.unmatchedAmount, 370.66, 0.05)
expect('团长服务费记录', summary.commission.leaderFeeRecords, 8338, 0)
expect('团长服务费总额', summary.commission.leaderFeeTotal, 11841.2, 0.05)
expect('团长服务费计入条数', summary.commission.leaderFeeCountedRecords, 6176, 0)
expect('团长服务费计入毛利', summary.commission.leaderFeeCountedAmount, 8753.83, 0.05)
expect('团长服务费退款不计', summary.commission.leaderFeeRefundAmount, 3087.37, 0.05)
expect('团长服务费未匹配金额', summary.commission.leaderFeeUnmatchedAmount, 0, 0.05)
expect('团长服务费自营金额', summary.commission.leaderFeeSelfAmount, 0, 0.05)
expect('达人佣金自营金额', summary.commission.selfOperatedAmount, 0, 0.05)
expect('抖音团长服务费记录数', summary.commission.byPlatform.find((stat) => stat.platform === '抖音')?.leaderRecords ?? 0, 8338, 0)
expect(
  '缺失成本件数',
  Math.round(summary.missingCosts.reduce((sum, item) => sum + item.settledQty, 0)),
  2214,
  0,
)

if (failed) {
  console.error(`\n${failed} 项校验未通过`)
  process.exitCode = 1
} else {
  console.log('\n全部基线校验通过')
}
