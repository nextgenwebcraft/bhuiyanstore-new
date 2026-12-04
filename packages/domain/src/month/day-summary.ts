import { Decimal, toDecimal } from "../decimal";
import { roundSettlement } from "../money";
import { staffCost } from "./money-kinds";
import { profitLinesOf, salesProfit, type ProfitLine } from "./sales-profit";
import type { DayInput, DayResult, MoneyKind, PersonDayResult, StaffId } from "./types";

export type DsrDaySummary = {
  staffId: StaffId;
  netSales: string;
  /** Sales money handed in: net sales − new market due. */
  salesCash: string;
  marketDueCreated: string;
  oldDuesCollected: string;
  /** D69's sales chain (`salesProfit`), for this one DSR; sums the same way across a range. */
  issuedValue: string;
  returnValue: string;
  damageSaleValue: string;
  commission: string;
  /** D107 মোট বিক্রি for this DSR: issued × sale − returned × sale. */
  totalSales: string;
  salesProfit: string;
};

export type DaySummary = {
  netSales: string;
  salesCash: string;
  oldDuesCollected: string;
  /** salesCash + old dues collected. */
  cashCollected: string;
  marketDueCreated: string;
  grossProfit: string;
  /** Billed value of stock received that day (Excel H); an excess is billed now, ordered goods were billed at the order (D48). */
  receivedValue: string;
  /** Cost value of stock at the end of the day. */
  stockValue: string;
  /** D60: samari value (issued × the day's sale price), returns, damage, shop commission. */
  issuedValue: string;
  returnValue: string;
  damageValue: string;
  /** D67: DSR-damaged pieces at the day's sale price (the dashboard chain's damage). */
  damageSaleValue: string;
  /** D67: purchase cost of the goods sold (delivered) that day. */
  costOfSold: string;
  commission: string;
  /** Category expenses (operating cost), the monthly ones (D155) included. */
  expenses: string;
  /** D155: the part of `expenses` entered as মাসিক খরচ; not paid from the day's cash. */
  monthlyExpenses: string;
  /** Σ staff shortage entries. */
  staffShortage: string;
  /** D67: money paid out for distributor staff that day, net of returns (`staffCost`). */
  staffCost: string;
  /** D69: the day's DSR-line profit (`salesProfit`). */
  salesProfit: string;
  /** D153: ড্যামেজ × (বিক্রয় − ক্রয় মূল্য) of the day's DSR lines (`salesProfit` parts). */
  damageMargin: string;
  byDsr: DsrDaySummary[];
  /** D154: the day's DSR lines by the SR who owns each sheet (D122); sums to the byDsr chain. */
  bySr: SrDaySummary[];
};

/** D154: D69's sales chain for the lines on one SR's sheets (whichever DSR sold them). */
export type SrDaySummary = {
  staffId: StaffId;
  issuedValue: string;
  returnValue: string;
  damageSaleValue: string;
  commission: string;
  totalSales: string;
  salesProfit: string;
};

const sum = (values: readonly string[]) =>
  values.reduce((total, v) => total.add(toDecimal(v)), new Decimal(0));

/**
 * D67 (amended 2026-10-22): এসআর খরচ. For a single day it is that day's change in what the SRs owe
 * (loans − repayments − offsets, negative on a repayment day); for a longer range it is what the
 * SRs owe at the end of the range.
 */
export function srCost(
  staff: readonly { opening: { srLoan: string }; closing: { srLoan: string } }[],
  singleDay: boolean,
): string {
  return roundSettlement(
    staff.reduce(
      (total, s) =>
        total
          .add(toDecimal(s.closing.srLoan))
          .sub(singleDay ? toDecimal(s.opening.srLoan) : new Decimal(0)),
      new Decimal(0),
    ),
  );
}

/**
 * `profitLinesOf`, grouped by the DSR who sold each line (same prices, same source data), or with
 * `keyOf` by another person such as the sheet-owner SR (D154).
 */
function profitLinesByPerson(
  day: DayResult,
  keyOf: (p: PersonDayResult) => StaffId = (p) => p.staffId,
): Map<StaffId, ProfitLine[]> {
  const byStaff = new Map<StaffId, ProfitLine[]>();
  for (const p of day.persons) {
    const product = day.products.find((x) => x.productId === p.productId);
    const batch = p.allocations[0];
    const key = keyOf(p);
    const lines = byStaff.get(key) ?? [];
    lines.push({
      issued: p.issued,
      returned: p.returned,
      damaged: p.damaged,
      commission: p.commission,
      salePrice: batch?.salePrice ?? product?.salePrice ?? "0",
      costPrice: batch?.costPrice ?? product?.costPrice ?? "0",
      ...(p.damageRate === null || p.damageRate === undefined ? {} : { damageRate: p.damageRate }),
    });
    byStaff.set(key, lines);
  }
  return byStaff;
}

/** D69's sales-chain columns for one person's lines (dashboard per-DSR and per-SR tables). */
function chainOf(lines: readonly ProfitLine[]) {
  const parts = salesProfit(lines);
  return {
    issuedValue: parts.issuedValue,
    returnValue: parts.returnValue,
    damageSaleValue: parts.damageValue,
    commission: parts.commission,
    totalSales: roundSettlement(toDecimal(parts.issuedValue).sub(toDecimal(parts.returnValue))),
    salesProfit: parts.profit,
  };
}

/**
 * The dashboard's per-day figures, from one engine day and that day's input (PLAN §6). Market due
 * not attributed to a DSR counts in the totals only.
 */
export function summarizeDay(day: DayResult, input: DayInput): DaySummary {
  const dsr = new Map<StaffId, { sales: Decimal; dueNew: Decimal; collected: Decimal }>();
  const row = (staffId: StaffId) => {
    let entry = dsr.get(staffId);
    if (!entry) {
      entry = { sales: new Decimal(0), dueNew: new Decimal(0), collected: new Decimal(0) };
      dsr.set(staffId, entry);
    }
    return entry;
  };
  for (const person of day.persons)
    row(person.staffId).sales = row(person.staffId).sales.add(person.amount);
  for (const entry of input.money ?? []) {
    if (!entry.staffId) continue;
    if (entry.kind === "marketDueNew")
      row(entry.staffId).dueNew = row(entry.staffId).dueNew.add(toDecimal(entry.amount));
    if (entry.kind === "marketDueCollected") {
      row(entry.staffId).collected = row(entry.staffId).collected.add(toDecimal(entry.amount));
    }
  }

  const sales = toDecimal(day.money.sales);
  const dueNew = toDecimal(day.money.marketDueNew);
  const collected = toDecimal(day.money.marketDueCollected);
  const salesCash = sales.sub(dueNew);
  const ofKind = (kind: MoneyKind) =>
    sum((input.money ?? []).filter((e) => e.kind === kind).map((e) => String(e.amount)));
  return {
    netSales: roundSettlement(sales),
    salesCash: roundSettlement(salesCash),
    oldDuesCollected: roundSettlement(collected),
    cashCollected: roundSettlement(salesCash.add(collected)),
    marketDueCreated: roundSettlement(dueNew),
    grossProfit: roundSettlement(sum(day.products.map((p) => p.grossProfit))),
    receivedValue: roundSettlement(sum(day.products.map((p) => p.receiptValue))),
    stockValue: roundSettlement(sum(day.products.map((p) => p.stockValue))),
    issuedValue: roundSettlement(sum(day.products.map((p) => p.issuedValue))),
    returnValue: roundSettlement(sum(day.products.map((p) => p.returnValue))),
    damageValue: roundSettlement(sum(day.products.map((p) => p.damageValue))),
    // D119: damage money at ড্যামেজ দর (else sale), same as the sheet cards.
    ...(() => {
      const parts = salesProfit(profitLinesOf(day));
      return {
        damageSaleValue: parts.damageValue,
        salesProfit: parts.profit,
        damageMargin: parts.damageMargin,
      };
    })(),
    costOfSold: roundSettlement(sum(day.products.map((p) => p.cost))),
    commission: roundSettlement(toDecimal(day.money.commission)),
    expenses: roundSettlement(toDecimal(day.money.expenses)),
    monthlyExpenses: roundSettlement(ofKind("monthlyExpense")),
    staffShortage: roundSettlement(ofKind("staffShortage")),
    staffCost: roundSettlement(toDecimal(staffCost(input.money ?? []))),
    byDsr: (() => {
      const dsrLines = profitLinesByPerson(day);
      return [...dsr].map(([staffId, v]) => ({
        staffId,
        netSales: roundSettlement(v.sales),
        salesCash: roundSettlement(v.sales.sub(v.dueNew)),
        marketDueCreated: roundSettlement(v.dueNew),
        oldDuesCollected: roundSettlement(v.collected),
        ...chainOf(dsrLines.get(staffId) ?? []),
      }));
    })(),
    // D154: the same lines by sheet-owner SR (legacy lines without one fall to their own DSR).
    bySr: [...profitLinesByPerson(day, (p) => p.srId ?? p.staffId)].map(([staffId, lines]) => ({
      staffId,
      ...chainOf(lines),
    })),
  };
}
