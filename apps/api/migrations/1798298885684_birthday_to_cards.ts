import { type Kysely, sql } from 'kysely';

// Migrations take Kysely<any>: they are frozen in time and must not follow schema.ts.

/**
 * A birthday lives on the person's card, not on the account (archive roadmap A13). Every member
 * gets a card in each of their families, as joining gives one now, and their birthday moves to it.
 */
export async function up(db: Kysely<any>): Promise<void> {
  // The schema owner may be a plain role: forced row security would hide every family's rows.
  await sql`alter table person no force row level security`.execute(db);
  await sql`
    do $$
    declare
      someone record;
      number int;
    begin
      for someone in
        select member.organization_id as family_id, member.user_id,
          left(coalesce(nullif(btrim("user".name), ''), split_part("user".email, '@', 1)), 190)
            as name
        from member
        join "user" on "user".id = member.user_id
        where not exists (
          select 1 from person
          where person.family_id = member.organization_id and person.user_id = member.user_id
        )
        order by member.created_at, member.id
      loop
        number := 1;
        loop
          insert into person (family_id, name, user_id, created_by)
          values (
            someone.family_id,
            case when number = 1 then someone.name else someone.name || ' (' || number || ')' end,
            someone.user_id,
            someone.user_id
          )
          on conflict do nothing;
          exit when found;
          number := number + 1;
        end loop;
      end loop;
    end
    $$`.execute(db);
  await sql`
    update person
    set birth_date = to_char("user".birthday, 'YYYY-MM-DD'), updated_at = now()
    from "user"
    where "user".id = person.user_id and "user".birthday is not null and person.birth_date is null`.execute(
    db,
  );
  await sql`alter table person force row level security`.execute(db);
  await db.schema.alterTable('user').dropColumn('birthday').execute();
}

/** The cards stay. Only a full date from 1900 on goes back: the account knew no other. */
export async function down(db: Kysely<any>): Promise<void> {
  await db.schema.alterTable('user').addColumn('birthday', 'date').execute();
  await sql`alter table person no force row level security`.execute(db);
  await sql`
    update "user" set birthday = card.birth_date::date
    from (
      select distinct on (user_id) user_id, birth_date from person
      where user_id is not null
        and birth_date ~ '^\\d{4}-\\d{2}-\\d{2}$' and birth_date >= '1900-01-01'
      order by user_id, updated_at desc, id
    ) card
    where card.user_id = "user".id`.execute(db);
  await sql`alter table person force row level security`.execute(db);
}
