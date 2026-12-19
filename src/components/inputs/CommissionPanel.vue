<script setup lang="ts">
import { computed } from 'vue'
import { useAppStore } from '@/stores/useAppStore'
import { fmtInt, fmtMoney, fmtPct } from '@/utils/format'

const store = useAppStore()

const commission = computed(() => store.summary?.commission ?? null)
const rows = computed(() => commission.value?.byPlatform ?? [])
const files = computed(() => (commission.value?.files ?? []).filter((file) => file.rows > 0))

const matchRate = computed(() => {
  const stats = commission.value
  if (!stats || !stats.totalAmount) return null
  return stats.matchedAmount / stats.totalAmount
})

const countedAmount = computed(() => {
  const stats = commission.value
  if (!stats) return 0
  return stats.matchedAmount + stats.leaderFeeCountedAmount
})

const selfTotalRecords = computed(() => {
  const stats = commission.value
  if (!stats) return 0
  return stats.selfOperatedRecords + stats.leaderFeeSelfRecords
})

const selfTotalAmount = computed(() => {
  const stats = commission.value
  if (!stats) return 0
  return stats.selfOperatedAmount + stats.leaderFeeSelfAmount
})
</script>

<template>
  <div class="subcard commission">
    <div class="subcard__head">
      <h3>商务订单 · 达人 / 团长费用</h3>
      <span class="badge badge--brand">达人佣金 {{ fmtInt(commission?.totalRecords ?? 0) }} 条</span>
      <span class="badge">团长服务费 {{ fmtInt(commission?.leaderFeeRecords ?? 0) }} 条</span>
      <span v-if="commission?.dedupeRecords" class="badge badge--warning">
        重复去重 {{ fmtInt(commission.dedupeRecords) }} 条
      </span>
      <span v-if="selfTotalRecords" class="badge">自营不计 {{ fmtInt(selfTotalRecords) }} 条</span>
      <span class="badge">{{ files.length }} 个文件</span>
    </div>
    <p class="subcard__desc">
      自动读取 excel/商务订单：达人佣金（抖音精选联盟·达人订单、视频号·带货费用、快手·预估推广佣金）与团长服务费（抖音精选联盟·团长订单·预估服务费收入），按订单号匹配，<strong>只有预估结算的订单才会产生费用</strong>，退款订单不计。归属规则：<strong>达人名称或团长机构明确含「洋奢」→ 视为自营，不计入外部费用</strong>；跨表校验：<strong>同一订单团长服务费与达人佣金金额相等 → 判定重复，只计达人佣金一次</strong>；金额不等则视为两笔独立外部费用。详见 docs/费用规范.md。
    </p>

    <div class="commission-summary">
      <div class="commission-cell">
        <span>达人佣金（外部·预估）</span>
        <strong class="num">{{ fmtMoney(commission?.totalAmount ?? 0) }}</strong>
      </div>
      <div class="commission-cell">
        <span>团长服务费（外部·预估）</span>
        <strong class="num">{{ fmtMoney(commission?.leaderFeeTotal ?? 0) }}</strong>
      </div>
      <div class="commission-cell">
        <span>计入毛利（仅结算订单·净额）</span>
        <strong class="num money--pos">{{ fmtMoney(countedAmount) }}</strong>
      </div>
      <div class="commission-cell">
        <span>重复校验·已去重</span>
        <strong class="num">
          {{ fmtInt(commission?.dedupeRecords ?? 0) }} 条
          <em class="muted">（{{ fmtMoney(commission?.dedupeAmount ?? 0) }}）</em>
        </strong>
      </div>
      <div class="commission-cell">
        <span>自营（不扣毛利）</span>
        <strong class="num muted">
          {{ fmtInt(selfTotalRecords) }} 条
          <em class="muted">（{{ fmtMoney(selfTotalAmount) }}）</em>
        </strong>
      </div>
      <div class="commission-cell">
        <span>达人佣金未匹配 / 匹配率</span>
        <strong class="num">
          {{ fmtInt(commission?.unmatchedRecords ?? 0) }} 条
          <em class="muted">（{{ fmtPct(matchRate) }}）</em>
        </strong>
      </div>
    </div>

    <div class="table-wrap commission-table">
      <table class="data">
        <thead>
          <tr>
            <th>平台</th>
            <th>达人佣金记录</th>
            <th>达人佣金总额</th>
            <th>达人佣金计入</th>
            <th>团长服务费记录</th>
            <th>团长服务费总额</th>
            <th>团长服务费计入</th>
            <th>重复去重</th>
            <th>自营（不扣）</th>
            <th>未匹配（达人 / 团长）</th>
          </tr>
        </thead>
        <tbody>
          <tr v-for="row in rows" :key="row.platform">
            <td class="platform-cell">{{ row.platform }}</td>
            <td>{{ fmtInt(row.records) }}</td>
            <td>{{ fmtMoney(row.amount) }}</td>
            <td class="money--pos">{{ fmtMoney(row.matchedAmount) }}</td>
            <td>{{ fmtInt(row.leaderRecords) }}</td>
            <td>{{ fmtMoney(row.leaderAmount) }}</td>
            <td class="money--pos">{{ fmtMoney(row.leaderCountedAmount) }}</td>
            <td :class="{ 'money--neg': row.dedupeRecords }">
              {{ fmtInt(row.dedupeRecords) }} 条
              <em v-if="row.dedupeRecords" class="muted">（{{ fmtMoney(row.dedupeAmount) }}）</em>
            </td>
            <td class="muted">
              {{ fmtInt(row.selfRecords + row.leaderSelfRecords) }} 条
              <em v-if="row.selfRecords + row.leaderSelfRecords" class="muted">
                （{{ fmtMoney(row.selfAmount + row.leaderSelfAmount) }}）
              </em>
            </td>
            <td :class="{ 'money--neg': row.unmatchedRecords + row.leaderUnmatchedRecords }">
              {{ fmtInt(row.unmatchedRecords) }} / {{ fmtInt(row.leaderUnmatchedRecords) }}
            </td>
          </tr>
          <tr v-if="!rows.length">
            <td colspan="10" class="muted">未读取到商务订单费用数据</td>
          </tr>
        </tbody>
      </table>
    </div>

    <div v-if="commission?.warnings?.length" class="commission-warnings">
      <p v-for="(warning, index) in commission.warnings" :key="index">{{ warning }}</p>
    </div>

    <div class="commission-files">
      <span v-for="file in files" :key="file.path" class="badge" :class="{ 'badge--negative': file.error }">
        {{ file.name }} · {{ fmtInt(file.rows) }} 行
      </span>
    </div>
  </div>
</template>

<style scoped>
.commission-summary {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(160px, 1fr));
  gap: 10px;
}

.commission-cell {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 10px 12px;
  border-radius: var(--radius-md);
  border: 1px solid var(--line);
  background: var(--surface-solid);
  font-size: 11px;
  color: var(--text-3);
}

.commission-cell strong {
  font-size: 15px;
  font-weight: 800;
  color: var(--text);
  letter-spacing: -0.01em;
}

.commission-cell em {
  font-style: normal;
  font-size: 11px;
  font-weight: 600;
}

.commission-table {
  max-height: 320px;
}

.commission-warnings {
  display: flex;
  flex-direction: column;
  gap: 2px;
  padding: 10px 12px;
  border-radius: 10px;
  background: var(--warning-soft);
  color: var(--warning);
  font-size: 11.5px;
}

.commission-files {
  display: flex;
  gap: 6px;
  flex-wrap: wrap;
}

.commission-files .badge {
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
}
</style>
