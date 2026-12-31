import { type Kysely, sql } from 'kysely';

// Migrations take Kysely<any>: they are frozen in time and must not follow schema.ts.

/**
 * Documents of several pages (archive roadmap A8d). A page is an asset of kind `page`: `page_of` is
 * its document, `page_number` its place from 1, `page_before` what it goes back to when taken out.
 * A document made of pages has `pages_version`, which grows with every change of them; its file is
 * a PDF made of the version `pdf_version`, and `pdf_error` says why the last one could not be.
 */
export async function up(db: Kysely<any>): Promise<void> {
  await sql`alter table asset
    add column page_of uuid references asset (id),
    add column page_number integer,
    add column page_before jsonb,
    add column pages_version integer,
    add column pdf_version integer,
    add column pdf_error text,
    drop constraint asset_kind_check`.execute(db);
  await sql`alter table asset
    add constraint asset_kind_check check (kind in ('photo', 'video', 'document', 'page')),
    add constraint asset_page_check check (
      (kind = 'page') = (page_of is not null)
      and (page_of is null) = (page_number is null)
      and (page_of is null) = (page_before is null)
      and page_number >= 1),
    add constraint asset_pages_check check (
      (pages_version is null or kind = 'document')
      and (pages_version is not null or (pdf_version is null and pdf_error is null))),
    -- Checked at the end of a statement, so that pages can change places in one.
    add constraint asset_page_number_unique unique (page_of, page_number)
      deferrable initially immediate`.execute(db);
  // A page may have a twin: its file restored from the trash. A document made of pages shows its
  // first page's file until it has a PDF.
  await sql`drop index asset_owner_upload_live_unique`.execute(db);
  await sql`create unique index asset_owner_upload_live_unique
    on asset (family_id, owner_id, (coalesce(original_blob_id, blob_id)))
    where deleted_at is null and page_of is null and pages_version is null`.execute(db);
}

/** Pages are what they were before; the documents made of them go, and their PDFs stay as unused blobs. */
export async function down(db: Kysely<any>): Promise<void> {
  await sql`alter table asset
    drop constraint asset_page_check,
    drop constraint asset_pages_check`.execute(db);
  // The schema owner may be a plain role: forced row security would hide every family's rows.
  await sql`alter table asset no force row level security`.execute(db);
  // An owner holds a file once: a page whose file is live elsewhere goes.
  await sql`delete from asset page where page.page_of is not null and page.deleted_at is null
    and exists (select from asset twin
      where twin.id <> page.id and twin.family_id = page.family_id
        and twin.owner_id = page.owner_id and twin.deleted_at is null
        and coalesce(twin.original_blob_id, twin.blob_id)
          = coalesce(page.original_blob_id, page.blob_id)
        and twin.pages_version is null
        and (twin.page_of is null or twin.id < page.id))`.execute(db);
  await sql`update asset set kind = page_before->>'kind', visibility = page_before->>'visibility',
    page_of = null, page_number = null, page_before = null
    where page_of is not null`.execute(db);
  await sql`delete from asset where pages_version is not null`.execute(db);
  await sql`alter table asset force row level security`.execute(db);
  await sql`drop index asset_owner_upload_live_unique`.execute(db);
  await sql`alter table asset
    drop constraint asset_page_number_unique,
    drop constraint asset_kind_check,
    drop column page_of,
    drop column page_number,
    drop column page_before,
    drop column pages_version,
    drop column pdf_version,
    drop column pdf_error`.execute(db);
  await sql`alter table asset
    add constraint asset_kind_check check (kind in ('photo', 'video', 'document'))`.execute(db);
  await sql`create unique index asset_owner_upload_live_unique
    on asset (family_id, owner_id, (coalesce(original_blob_id, blob_id)))
    where deleted_at is null`.execute(db);
}
