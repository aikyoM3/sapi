const fs = require('fs/promises');
const path = require('path');
const { Pool } = require('pg');
require('dotenv').config({ path: path.join(__dirname, '..', '.env') });

const apply = process.argv.includes('--apply');
const usernameFlag = process.argv.indexOf('--username');
const username = usernameFlag >= 0 ? process.argv[usernameFlag + 1] : 'admin2';
const pool = new Pool({
  host: process.env.DB_HOST,
  port: Number(process.env.DB_PORT || 5432),
  database: process.env.DB_NAME,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
});

const numberTime = (value) => value ? new Date(value).getTime() || 0 : 0;
const referenceCount = (row) => row.mapping_refs + row.unit_refs + row.invoice_refs;

function chooseKeeper(rows) {
  return [...rows].sort((left, right) =>
    right.mapping_refs - left.mapping_refs
    || referenceCount(right) - referenceCount(left)
    || numberTime(right.kiotviet_modified_at) - numberTime(left.kiotviet_modified_at)
    || right.product_id - left.product_id)[0];
}

function chooseCurrentSource(rows) {
  return [...rows].sort((left, right) =>
    numberTime(right.kiotviet_modified_at) - numberTime(left.kiotviet_modified_at)
    || right.product_id - left.product_id)[0];
}

async function main() {
  const userResult = await pool.query('SELECT user_id,username FROM users WHERE LOWER(username)=LOWER($1)', [username]);
  if (!userResult.rowCount) throw new Error(`Không tìm thấy tài khoản ${username}.`);
  const user = userResult.rows[0];
  const { rows } = await pool.query(`
    SELECT p.*,
      (SELECT COUNT(*)::int FROM productmapping pm WHERE pm.local_product_id=p.product_id) mapping_refs,
      (SELECT COUNT(*)::int FROM productunit pu WHERE pu.product_id=p.product_id) unit_refs,
      (SELECT COUNT(*)::int FROM purchaseinvoiceitem pii WHERE pii.product_id=p.product_id) invoice_refs
    FROM product p
    WHERE p.user_id=$1 AND p.product_code IS NOT NULL
      AND EXISTS (
        SELECT 1 FROM product other
        WHERE other.user_id=p.user_id AND other.product_id<>p.product_id
          AND other.product_code=p.product_code AND other.product_name=p.product_name
      )
    ORDER BY p.product_code,p.product_name,p.product_id
  `, [user.user_id]);

  const groups = new Map();
  for (const row of rows) {
    const key = JSON.stringify([row.product_code, row.product_name]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }
  const plan = [...groups.values()].map((group) => {
    const keeper = chooseKeeper(group);
    const source = chooseCurrentSource(group);
    return { keeper, source, losers: group.filter((row) => row.product_id !== keeper.product_id) };
  });
  const losers = plan.flatMap((entry) => entry.losers);
  const summary = {
    username: user.username,
    user_id: user.user_id,
    duplicate_groups: plan.length,
    rows_to_delete: losers.length,
    keepers_with_mapping: plan.filter((entry) => entry.keeper.mapping_refs > 0).length,
    moved_mapping_refs: losers.reduce((sum, row) => sum + row.mapping_refs, 0),
    moved_unit_refs: losers.reduce((sum, row) => sum + row.unit_refs, 0),
    moved_invoice_refs: losers.reduce((sum, row) => sum + row.invoice_refs, 0),
    mode: apply ? 'apply' : 'dry-run',
  };
  if (!apply) {
    console.log(JSON.stringify(summary, null, 2));
    return;
  }

  const backupDir = process.env.SAPI_BACKUP_DIR || path.join(__dirname, '..', 'backups');
  await fs.mkdir(backupDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const backupPath = path.join(backupDir, `duplicate-products-${user.username}-${stamp}.json`);
  await fs.writeFile(backupPath, JSON.stringify({ summary, plan }, null, 2), 'utf8');

  const loserIds = [];
  const keeperForLoser = [];
  for (const entry of plan) for (const loser of entry.losers) {
    loserIds.push(loser.product_id);
    keeperForLoser.push(entry.keeper.product_id);
  }
  const keeperIds = plan.map((entry) => entry.keeper.product_id);
  const sourceIds = plan.map((entry) => entry.source.kiotviet_id);
  const sourceCodes = plan.map((entry) => entry.source.product_code);
  const sourceNames = plan.map((entry) => entry.source.product_name);
  const sourceUnits = plan.map((entry) => entry.source.primary_unit);
  const sourceQuantities = plan.map((entry) => entry.source.quantity);
  const sourceCategoryIds = plan.map((entry) => entry.source.kiotviet_category_id);
  const sourceModified = plan.map((entry) => entry.source.kiotviet_modified_at);

  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const referenceParams = [loserIds, keeperForLoser];
    await client.query(`UPDATE productmapping target SET local_product_id=plan.keeper_id
      FROM UNNEST($1::int[],$2::int[]) plan(loser_id,keeper_id)
      WHERE target.local_product_id=plan.loser_id`, referenceParams);
    await client.query(`UPDATE productunit target SET product_id=plan.keeper_id
      FROM UNNEST($1::int[],$2::int[]) plan(loser_id,keeper_id)
      WHERE target.product_id=plan.loser_id`, referenceParams);
    await client.query(`UPDATE purchaseinvoiceitem target SET product_id=plan.keeper_id
      FROM UNNEST($1::int[],$2::int[]) plan(loser_id,keeper_id)
      WHERE target.product_id=plan.loser_id`, referenceParams);
    const deleted = await client.query('DELETE FROM product WHERE user_id=$1 AND product_id=ANY($2::int[])', [user.user_id, loserIds]);
    await client.query(`UPDATE product target SET
        kiotviet_id=source.kiotviet_id, product_code=source.product_code,
        product_name=source.product_name, primary_unit=source.primary_unit,
        quantity=source.quantity, kiotviet_category_id=source.category_id,
        kiotviet_modified_at=source.modified_at
      FROM UNNEST($1::int[],$2::bigint[],$3::text[],$4::text[],$5::text[],
        $6::float8[],$7::bigint[],$8::timestamptz[])
      source(keeper_id,kiotviet_id,product_code,product_name,primary_unit,quantity,category_id,modified_at)
      WHERE target.product_id=source.keeper_id AND target.user_id=$9`,
    [keeperIds, sourceIds, sourceCodes, sourceNames, sourceUnits, sourceQuantities,
      sourceCategoryIds, sourceModified, user.user_id]);
    await client.query('COMMIT');
    console.log(JSON.stringify({ ...summary, deleted_rows: deleted.rowCount, backup: backupPath }, null, 2));
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
  }
}

main().catch((error) => {
  console.error(error.stack || error.message);
  process.exitCode = 1;
}).finally(() => pool.end());
