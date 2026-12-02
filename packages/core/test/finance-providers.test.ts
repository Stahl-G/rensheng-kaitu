import { readFileSync, rmSync } from "node:fs";
import { expect, it } from "vitest";
import {
  addRecord,
  commitFinanceImport,
  discardFinanceImport,
  financeAccounts,
  financeInvestments,
  previewFinanceImport,
  readRecords,
  stageFinanceUpload,
} from "../src/index.js";
import { clonedWorkspace } from "./helpers.js";

const cases = [
  ["wechat", "wechat.csv", "-12.34", "expense"],
  ["alipay-csv", "alipay-csv.csv", "4.20", "refund"],
  ["cmb", "cmb.csv", "-1234.50", "transfer"],
  ["icbc", "icbc.csv", "-13.40", "expense"],
  ["ccb", "ccb.csv", "-3.40", "expense"],
  ["boc", "boc.csv", "-71.89", "expense"],
  ["jd", "jd.csv", "-60.90", "expense"],
  ["mt", "mt.csv", "21.17", "refund"],
  ["hxsec", "hxsec.csv", "19", "sale"],
  ["htsec", "htsec.csv", "-21", "buy"],
  ["ibkr", "ibkr.xml", "-20.35", "buy"],
] as const;
it.each(cases)("%s 示例：解析方向、确认写入、去重与放弃", async (format, fixture, amount, category) => {
  const native: Record<string, string> = {
    wechat: "wechat.xlsx",
    ccb: "ccb.xls",
    hxsec: "hxsec.xls",
    htsec: "htsec.xlsx",
  };
  for (const fixtureName of [
    fixture,
    ...(native[format] ? [native[format]] : []),
    ...(format === "htsec" ? ["htsec-today.csv"] : []),
  ]) {
    const ws = await clonedWorkspace();
    try {
      const account = addRecord(ws, "finance_account", {
        name: "Synthetic Account",
        kind: "bank",
        currency: "CNY",
        source: "manual",
      }).record.id;
      const options = { account, ...(format === "htsec" ? { tradeDate: "2026-10-01" } : {}) };
      const bytes = readFileSync(new URL(`./fixtures/finance/${fixtureName}`, import.meta.url));
      const file = stageFinanceUpload(ws, fixtureName, bytes);
      const preview = await previewFinanceImport(ws, file, options);
      expect(preview).toMatchObject({ format, added: 1, errors: [] });
      expect(preview.rows[0]).toMatchObject({ amount, category });
      expect(readRecords(ws, "finance_transaction")).toHaveLength(0);
      const committed = await commitFinanceImport(ws, file, options);
      expect(committed.added).toBe(1);
      const record = readRecords(ws, "finance_transaction")[0];
      expect(record).toMatchObject({ amount, category, account });
      if (format === "alipay-csv")
        expect(record).toMatchObject({
          source_status: "退款成功",
          source_direction: "收入",
          original_source_transaction_id: "s-old",
        });
      if (["wechat", "boc", "jd", "mt"].includes(format)) expect(record?.account_last4).toBe("1234");
      const again = stageFinanceUpload(ws, fixtureName, bytes);
      expect(await commitFinanceImport(ws, again, options)).toMatchObject({
        added: 0,
        skipped: 1,
        version: null,
      });
      const abandoned = stageFinanceUpload(ws, fixtureName, bytes);
      discardFinanceImport(ws, abandoned);
      expect(ws.exists(abandoned)).toBe(false);
      expect(readRecords(ws, "finance_transaction")).toHaveLength(1);
    } finally {
      rmSync(ws.root, { recursive: true, force: true });
    }
  }
});

it("信用卡账单的消费增加欠款，还款减少欠款", async () => {
  const ws = await clonedWorkspace();
  try {
    const account = addRecord(ws, "finance_account", {
      name: "Synthetic Card",
      kind: "credit",
      currency: "CNY",
      source: "manual",
      ts: "2026-09-01T00:00:00Z",
      balance_at: "2026-09-01T00:00:00Z",
      balance: "100",
    }).record.id;
    const file = stageFinanceUpload(
      ws,
      "card.csv",
      Buffer.from(
        "2026年10月\n交易日,记账日,人民币金额,卡号末四位,交易摘要\n10/01,10/02,32.15,0001,消费\n10/03,10/03,-20.05,0001,信用卡还款",
      ),
    );
    expect((await previewFinanceImport(ws, file, { account })).errors).toEqual([]);
    await commitFinanceImport(ws, file, { account });
    expect(
      financeAccounts(ws, { asOf: "2026-11-01T00:00:00Z" }).accounts.find((a) => a.id === account)?.balance
        .amount,
    ).toBe("112.1");
  } finally {
    rmSync(ws.root, { recursive: true, force: true });
  }
});

it("IBKR 已平仓卖出保留报表成本，开仓卖出不推算收益", async () => {
  const ws = await clonedWorkspace();
  try {
    const trade = (id: string, side: string) =>
      `<Trade assetCategory="STK" tradeID="${id}" currency="USD" buySell="SELL" dateTime="2026-10-03T17:00:00Z" quantity="-4" tradePrice="15" tradeMoney="-60" netCash="59.80" cost="-40.10" openCloseIndicator="${side}"/>`;
    const file = stageFinanceUpload(
      ws,
      "trades.xml",
      Buffer.from(`<FlexQueryResponse>${trade("close", "C")}</FlexQueryResponse>`),
    );
    expect((await previewFinanceImport(ws, file)).rows[0]?.cost).toBe("40.10");
    await commitFinanceImport(ws, file, {});
    expect(financeInvestments(ws, { asOf: "2026-11-01T00:00:00Z" }).currencies[0]?.realized_gain.amount).toBe(
      "19.7",
    );
    const open = stageFinanceUpload(
      ws,
      "open.xml",
      Buffer.from(`<FlexQueryResponse>${trade("short", "O")}</FlexQueryResponse>`),
    );
    expect((await previewFinanceImport(ws, open)).rows[0]?.cost).toBeNull();
  } finally {
    rmSync(ws.root, { recursive: true, force: true });
  }
});
