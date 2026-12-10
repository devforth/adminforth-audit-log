import { test } from "node:test";
import assert from "node:assert/strict";
import AuditLogPlugin from "../dist/index.js";

function setup(dbRecord, { columns, dataSourceColumns } = {}) {
  const logged = [];
  const plugin = new AuditLogPlugin({
    resourceColumns: {
      resourceIdColumnName: "resource_id",
      resourceActionColumnName: "action",
      resourceDataColumnName: "diff",
      resourceUserIdColumnName: "user_id",
      resourceRecordIdColumnName: "record_id",
      resourceCreatedColumnName: "created_at",
    },
  });
  plugin.auditLogResource = "audit_logs";
  plugin.getIpAndCountry = async () => ({ country: null, clientIp: null });
  plugin.adminforth = {
    connectors: { db: { getRecordByPrimaryKey: async () => dbRecord } },
    resource: () => ({ asSystem: () => ({ create: async (record) => { logged.push(record); return {}; } }) }),
  };
  columns ??= [
    { name: "id", primaryKey: true },
    { name: "email" },
    { name: "secret", backendOnly: true },
  ];
  // core sets dataSourceColumns to the non-virtual columns, and may push extra ones (the password hash) at login
  const resource = { resourceId: "users", dataSource: "db", columns, dataSourceColumns: dataSourceColumns ?? columns.filter((c) => !c.virtual) };
  return { plugin, resource, logged };
}

const user = { pk: "1", dbUser: {} };

test("edit: undeclared fields of the old record stay out of the log", async () => {
  const { plugin, resource, logged } = setup({ id: 1, email: "b@x", secret: "s1" });
  const oldRecord = { id: 1, email: "a@x", secret: "s1", password_hash: "h" };
  await plugin.createLogRecord(resource, "edit", { email: "b@x" }, user, oldRecord);
  assert.deepEqual(logged[0].diff, { oldRecord: { email: "a@x" }, newRecord: { email: "b@x" } });
});

test("delete: undeclared fields stay out of the log and the hook's record is not changed", async () => {
  const { plugin, resource, logged } = setup(null);
  const record = { id: 1, email: "a@x", secret: "s1", password_hash: "h" };
  await plugin.createLogRecord(resource, "delete", record, user, record);
  assert.deepEqual(logged[0].diff, { oldRecord: { id: 1, email: "a@x", secret: "<hidden value before>" }, newRecord: {} });
  assert.deepEqual(record, { id: 1, email: "a@x", secret: "s1", password_hash: "h" });
});

test("an owner-only backendOnly rule still masks the owner's own change: other admins read the log", async () => {
  const columns = [
    { name: "id", primaryKey: true },
    { name: "api_key", backendOnly: ({ adminUser, meta }) => String(meta.pk) !== String(adminUser.pk) },
  ];
  const { plugin, resource, logged } = setup({ id: 1, api_key: "NEW-KEY" }, { columns });
  await plugin.createLogRecord(resource, "edit", { api_key: "NEW-KEY" }, user, { id: 1, api_key: "OLD-KEY" });
  assert.deepEqual(logged[0].diff, {
    oldRecord: { api_key: "<hidden value before>" },
    newRecord: { api_key: "<hidden value after>" },
  });
});

test("the password hash column core adds at login is masked when it changes and left out when it does not", async () => {
  const columns = [{ name: "id", primaryKey: true }, { name: "email" }];
  const dataSourceColumns = [...columns, { name: "password_hash", backendOnly: true }];

  const changed = setup({ id: 1, email: "a@x", password_hash: "h2" }, { columns, dataSourceColumns });
  await changed.plugin.createLogRecord(changed.resource, "edit", { password_hash: "h2" }, user, { id: 1, email: "a@x", password_hash: "h1" });
  assert.deepEqual(changed.logged[0].diff, {
    oldRecord: { password_hash: "<hidden value before>" },
    newRecord: { password_hash: "<hidden value after>" },
  });

  const unchanged = setup({ id: 1, email: "b@x", password_hash: "h1" }, { columns, dataSourceColumns });
  await unchanged.plugin.createLogRecord(unchanged.resource, "edit", { email: "b@x" }, user, { id: 1, email: "a@x", password_hash: "h1" });
  assert.deepEqual(unchanged.logged[0].diff, { oldRecord: { email: "a@x" }, newRecord: { email: "b@x" } });
});
