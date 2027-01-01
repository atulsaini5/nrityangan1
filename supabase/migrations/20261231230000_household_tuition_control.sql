-- Additive receipt control plane. No original identifiers, evidence, charges or
-- allocations are deleted. Student rates are NOT household tuition amounts.
-- Requires the existing 20261231223000 household membership migration.
-- Serialize with live Billing edits and invalidate snapshots opened before rollout.
update public.billing_revision set version=version+1;
alter table public.billing_households add column display_name text;
alter table public.billing_households add column monthly_tuition integer check(monthly_tuition>=0);
alter table public.billing_receipts add column tuition_state text not null default 'review'
 check(tuition_state in ('review','confirmed','not_tuition','ignored'));
alter table public.billing_receipts add column note text not null default '' check(length(note)<=1000);
alter table public.billing_batches add column voided boolean not null default false;
create table public.billing_status_history (
 id bigint generated always as identity primary key, student uuid not null references public.students,
 status text not null check(status in ('active','inactive')), effective date not null,
 recorded timestamptz not null default now(), baseline boolean not null default false
);
create table public.billing_corrections (
 id bigint generated always as identity primary key, receipt uuid not null references public.billing_receipts,
 previous jsonb not null, current_value jsonb not null, reason text not null,
 payer_identity text, payer_before text, payer_after text,
 created timestamptz not null default now(), undone boolean not null default false
);
create table public.billing_household_payers (
 identity text primary key, household text not null references public.billing_households
);
create trigger billing_record after insert or update or delete on public.billing_household_payers for each row execute function public.billing_record();
create table public.billing_import_updates (
 batch uuid references public.billing_batches, receipt uuid references public.billing_receipts,
 previous jsonb not null, current_value jsonb not null, primary key(batch,receipt)
);
do $$ declare t text; begin
 foreach t in array array['billing_status_history','billing_corrections','billing_household_payers','billing_import_updates'] loop
  execute format('alter table public.%I enable row level security',t);
  execute format('revoke all on public.%I from public,anon,authenticated,service_role',t);
 end loop;
end $$;
select set_config('billing.action','household_migration',true);
insert into public.billing_status_history(student,status,effective,baseline)
 select id,status,(now() at time zone 'America/Los_Angeles')::date,true from public.students where kind='student';

create or replace function public.billing_open(m text) returns void language plpgsql set search_path=pg_catalog,public as $$
begin
 if current_setting('billing.control',true)='on' then return; end if;
 if exists(select from billing_periods where month=m and finalized) then raise exception 'Reopen % before changing its activity.',m; end if;
end $$;
select set_config('billing.control','on',true);

create or replace function public.billing_student_household(sid uuid) returns text
 language sql stable security definer set search_path=pg_catalog,public as $$
 select coalesce(h.display_name,h.household) from billing_profiles p join billing_households h on h.household=p.household where p.student=sid
$$;

-- Retain the exact receipt household, or infer only unanimous explicit student
-- links. Conflicting or incomplete links remain review items. Names never merge.
with candidates as (
 select r.id, array_remove(array_agg(distinct x.household),null) homes,
  bool_or(x.student is not null and x.household is null) incomplete
 from public.billing_receipts r
 left join lateral (
  select null::uuid student,r.household where r.household is not null
  union all select r.recipient,m.household from public.billing_profiles m where m.student=r.recipient
  union all select r.recipient,null::text where r.recipient is not null and not exists(select from public.billing_profiles where student=r.recipient)
  union all select c.student,m.household from public.billing_allocations a join public.billing_charges c on c.id=a.charge
   left join public.billing_profiles m on m.student=c.student where a.receipt=r.id and a.cents>0
 ) x on true
 group by r.id
)
update public.billing_receipts r set household=c.homes[1],tuition_state='confirmed'
 from candidates c where c.id=r.id and cardinality(c.homes)=1 and not coalesce(c.incomplete,false)
 and r.kind='payment' and r.status='completed'
 and not exists(select from public.billing_allocations a join public.billing_charges b on b.id=a.charge
   where a.receipt=r.id and b.category<>'tuition');
update public.billing_receipts r set tuition_state='confirmed' where r.kind='refund' and r.linked is not null
 and exists(select from public.billing_receipts original where original.id=r.linked and original.tuition_state='confirmed');

create function public.billing_student_status_record() returns trigger language plpgsql security definer set search_path=pg_catalog,public as $$
begin
 if new.kind='student' and (tg_op='INSERT' or new.status is distinct from old.status) then
  insert into billing_status_history(student,status,effective,baseline) values(new.id,new.status,
   coalesce(nullif(current_setting('billing.status_date',true),'')::date,(now() at time zone 'America/Los_Angeles')::date),tg_op='INSERT');
 end if;
 return null;
end $$;
create trigger billing_student_status after insert or update on public.students for each row execute function public.billing_student_status_record();

create function public.billing_receipt_correction() returns trigger language plpgsql set search_path=pg_catalog,public as $$
begin
 if (old.household,old.tuition_state,old.note,old.linked,old.kind) is distinct from (new.household,new.tuition_state,new.note,new.linked,new.kind) then
  insert into billing_corrections(receipt,previous,current_value,reason)
   values(new.id,jsonb_build_object('household',old.household,'tuition_state',old.tuition_state,'note',old.note,'linked',old.linked,'kind',old.kind),
    jsonb_build_object('household',new.household,'tuition_state',new.tuition_state,'note',new.note,'linked',new.linked,'kind',new.kind),
    coalesce(nullif(current_setting('billing.reason',true),''),current_setting('billing.action',true),'correction'));
 end if;
 return null;
end $$;
create trigger billing_correction after update on public.billing_receipts for each row execute function public.billing_receipt_correction();

alter function public.billing_state(text) rename to billing_legacy_state;
create function public.billing_state(m text) returns jsonb language sql stable security definer set search_path=pg_catalog,public as $$
 select billing_legacy_state(m)||jsonb_build_object(
  'members',coalesce((select jsonb_agg(jsonb_build_object('student',student,'household',household)) from billing_profiles where household is not null),'[]'),
  'householdPayers',coalesce((select jsonb_agg(to_jsonb(x)) from billing_household_payers x),'[]'),
  'studentVersions',coalesce((select jsonb_object_agg(id,version) from students where kind='student'),'{}'),
  'statusHistory',coalesce((select jsonb_agg(to_jsonb(x) order by effective,id) from billing_status_history x),'[]'),
  'corrections',coalesce((select jsonb_agg(to_jsonb(x) order by id desc) from billing_corrections x),'[]'),
  'batches',coalesce((select jsonb_agg(to_jsonb(x) order by created desc) from
    (select id,source,account,digest,month,mapping,created,voided from billing_batches) x),'[]'))
$$;

create function public.billing_control(p jsonb) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare
 op text:=p->>'action'; m billing_month:=p->>'month'; h text:=nullif(p->>'household','');
 sid uuid:=nullif(p->>'student','')::uuid; rec billing_receipts; orig billing_receipts;
 f jsonb; choice jsonb; bid uuid; undo billing_corrections; identity_key text; prior jsonb; upd record; restoring boolean;
 correction_id bigint; next_correction bigint; prior_household text;
 today date:=(now() at time zone 'America/Los_Angeles')::date;
begin
 if m is null then raise exception 'Choose a year.'; end if;
 perform set_config('billing.control','on',true);
 perform set_config('billing.action',op,true);
 perform set_config('billing.reason',coalesce(p->>'reason',''),true);
 update billing_revision set version=version+1 where version=(p->>'version')::bigint;
 if not found then raise exception 'Refresh and review again.' using errcode='40001'; end if;
 if op='control_household' then
  if length(trim(coalesce(p->>'name',''))) not between 1 and 120 then raise exception 'Enter a household name.'; end if;
  if exists(select from billing_households where household is distinct from h and
   lower(regexp_replace(trim(coalesce(display_name,household)),'[[:space:]]+',' ','g'))=
   lower(regexp_replace(trim(p->>'name'),'[[:space:]]+',' ','g'))) then
   raise exception 'A household with that name exists. Choose it or use a distinct household name.';
  end if;
  if h is null then h:=gen_random_uuid()::text;
   insert into billing_households(household,display_name,monthly_tuition) values(h,trim(p->>'name'),(p->>'tuition')::int);
  else
   update billing_households set display_name=trim(p->>'name'),monthly_tuition=(p->>'tuition')::int where household=h;
   if not found then raise exception 'Choose a household.'; end if;
  end if;
 elsif op='control_student' then
  if not exists(select from billing_households where household=h) then raise exception 'Choose a household.'; end if;
  if sid is null then
   insert into students(display_name) values(trim(p->>'name')) returning id into sid;
  else
   perform 1 from students where id=sid and kind='student' for update;
   if not found then raise exception 'Choose a student.'; end if;
   if (select version from students where id=sid) is distinct from (p->>'student_version')::int then raise exception 'Student changed. Refresh and review again.' using errcode='40001'; end if;
   insert into student_changes(student_id,previous_record) values(sid,student_detail(sid));
   update students set display_name=trim(p->>'name'),version=version+1,updated_at=now() where id=sid;
  end if;
  insert into billing_profiles(student,household,enabled,pauses,notes,holds,membership_only)
   values(sid,h,false,'{}','','{}',true) on conflict(student) do update set household=excluded.household;
 elsif op='control_status' then
  if p->>'status' not in ('active','inactive') or (p->>'effective')::date>today or
    (p->>'effective')::date is null then raise exception 'Choose a status and effective date through today.'; end if;
  perform 1 from students where id=sid and kind='student' for update;
  if not found then raise exception 'Choose a student.'; end if;
  if (select version from students where id=sid) is distinct from (p->>'student_version')::int then raise exception 'Student changed. Refresh and review again.' using errcode='40001'; end if;
  if exists(select from billing_status_history where student=sid and not baseline and effective>(p->>'effective')::date) then
   raise exception 'Use an effective date on or after the last status change.';
  end if;
  perform set_config('billing.status_date',p->>'effective',true);
  insert into student_changes(student_id,previous_record) values(sid,student_detail(sid));
  update students set status=p->>'status',version=version+1,updated_at=now() where id=sid;
 elsif op='control_manual' then
  insert into billing_receipts(source,account,received,payer,memo,currency,gross,kind,status,household,tuition_state)
   values('Manual',p->>'method',(p->>'received')::date,coalesce((select display_name from billing_households where household=h),h),
    coalesce(p->>'note',''),'USD',(p->>'amount')::int,'payment','completed',h,'confirmed');
  if h is null then raise exception 'Choose a household.'; end if;
 elsif op='control_correct' then
  select * into strict rec from billing_receipts where id=(p->>'receipt')::uuid;
  select max(id) into correction_id from billing_corrections where receipt=rec.id;
  if coalesce(trim(p->>'reason'),'')='' then raise exception 'Add a short correction reason.'; end if;
  if p->>'classification'='confirmed' and not (
   (h is not null and rec.kind in ('payment','review','duplicate') and rec.status='completed' and rec.gross>0 and rec.received is not null and rec.currency='USD') or
   (rec.kind='refund' and rec.linked is not null and rec.status='completed')) then
   raise exception 'Choose a household and a completed incoming USD payment, or a linked refund.';
  end if;
  update billing_receipts set household=h,tuition_state=p->>'classification',note=coalesce(p->>'note',''),
   kind=case when p->>'classification'='confirmed' and kind in ('review','duplicate') then 'payment' else kind end,
   linked=case when kind='refund' and p->>'classification'<>'confirmed' then null else linked end where id=rec.id;
  if (p->>'remember')::boolean and h is not null then
   if p->>'classification'<>'confirmed' or rec.kind='refund' then raise exception 'Only remember a confirmed tuition receipt match.'; end if;
   identity_key:=jsonb_build_array(rec.source,rec.account,lower(trim(coalesce(rec.payer,''))),lower(trim(coalesce(rec.identifier,''))),
    lower(trim(coalesce(rec.email,''))),lower(trim(coalesce(rec.phone,''))))::text;
   if concat(rec.payer,rec.identifier,rec.email,rec.phone)='' then raise exception 'No payer identity to remember.'; end if;
   select household into prior_household from billing_household_payers where identity=identity_key;
   insert into billing_household_payers values(identity_key,h) on conflict(identity) do update set household=excluded.household;
   select max(id) into next_correction from billing_corrections where receipt=rec.id;
   if next_correction is not distinct from correction_id then
    select * into rec from billing_receipts where id=rec.id;
    prior:=jsonb_build_object('household',rec.household,'tuition_state',rec.tuition_state,'note',rec.note,'linked',rec.linked,'kind',rec.kind);
    insert into billing_corrections(receipt,previous,current_value,reason) values(rec.id,prior,prior,p->>'reason') returning id into next_correction;
   end if;
   update billing_corrections set payer_identity=identity_key,payer_before=prior_household,payer_after=h where id=next_correction;
  end if;
 elsif op='control_payer' then
  if h is null then delete from billing_household_payers where identity=p->>'identity';
  else update billing_household_payers set household=h where identity=p->>'identity'; end if;
  if not found then raise exception 'Refresh the saved payer matches.'; end if;
 elsif op='control_refund' then
  select * into strict orig from billing_receipts where id=(p->>'original')::uuid and kind='payment' and status='completed' and tuition_state='confirmed';
  if (p->>'amount')::int<=0 or (p->>'amount')::int is null then raise exception 'Enter a positive refund amount.'; end if;
  if nullif(p->>'receipt','') is not null then
   select * into strict rec from billing_receipts where id=(p->>'receipt')::uuid and kind='refund' and linked is null and status='completed';
   update billing_receipts set linked=orig.id,tuition_state='confirmed' where id=rec.id;
  else
   insert into billing_receipts(source,account,received,payer,memo,currency,gross,kind,status,linked,household,tuition_state)
    values('Manual','Refund',(p->>'received')::date,orig.payer,coalesce(p->>'note',''),'USD',-(p->>'amount')::int,'refund','completed',orig.id,orig.household,'confirmed');
  end if;
 elsif op='control_undo' then
  select * into strict undo from billing_corrections where id=(p->>'correction')::bigint and not undone for update;
  select * into strict rec from billing_receipts where id=undo.receipt;
  if undo.payer_identity is not null then
   if (select household from billing_household_payers where identity=undo.payer_identity) is distinct from undo.payer_after then
    raise exception 'The saved payer match changed again. Review it before undoing this correction.';
   end if;
   if undo.payer_before is null then delete from billing_household_payers where identity=undo.payer_identity;
   else insert into billing_household_payers values(undo.payer_identity,undo.payer_before) on conflict(identity) do update set household=excluded.household; end if;
  end if;
  if jsonb_build_object('household',rec.household,'tuition_state',rec.tuition_state,'note',rec.note,'linked',rec.linked,'kind',rec.kind)<>undo.current_value then
   raise exception 'This payment changed again. Review its current details before correcting.';
  end if;
  select max(id) into correction_id from billing_corrections where receipt=rec.id;
  update billing_receipts set household=undo.previous->>'household',tuition_state=undo.previous->>'tuition_state',
    note=undo.previous->>'note',linked=(undo.previous->>'linked')::uuid,kind=undo.previous->>'kind' where id=rec.id;
  if undo.payer_identity is not null then
   select max(id) into next_correction from billing_corrections where receipt=rec.id;
   if next_correction is not distinct from correction_id then
    insert into billing_corrections(receipt,previous,current_value,reason) values(rec.id,undo.current_value,undo.previous,'Undo saved payer correction') returning id into next_correction;
   end if;
   update billing_corrections set payer_identity=undo.payer_identity,payer_before=undo.payer_after,payer_after=undo.payer_before
    where id=next_correction;
  end if;
  update billing_corrections set undone=true where id=undo.id;
 elsif op='control_void_import' then
  bid:=(p->>'batch')::uuid; restoring:=not coalesce((p->>'voided')::boolean,true);
  for upd in select * from billing_import_updates where batch=bid and
   exists(select from billing_batches where id=bid and voided=restoring) loop
   select * into strict rec from billing_receipts where id=upd.receipt;
   if to_jsonb(rec) is distinct from (case when restoring then upd.previous else upd.current_value end) then
    raise exception 'A payment updated by this import changed again. Review its corrections before undoing or restoring the import.';
   end if;
   prior:=case when restoring then upd.current_value else upd.previous end;
   update billing_receipts set status=prior->>'status',fee=(prior->>'fee')::int,net=(prior->>'net')::int,
    received=(prior->>'received')::date,original=prior->>'original',zone=prior->>'zone',kind=prior->>'kind',
    email=prior->>'email',phone=prior->>'phone',household=prior->>'household',tuition_state=prior->>'tuition_state',
    note=prior->>'note',linked=(prior->>'linked')::uuid where id=upd.receipt;
  end loop;
  update billing_batches set voided=not restoring where id=bid;
  if not found then raise exception 'Choose an import.'; end if;
 elsif op='control_import' then
  for f in select value from jsonb_array_elements(p->'files') loop
   select coalesce(jsonb_agg(to_jsonb(r)),'[]') into prior from billing_receipts r where
    r.source=f->>'source' and r.account=f->>'account' and exists(
     select from jsonb_array_elements(f->'rows') x where x->>'decision'='update' and x->>'external'=r.external);
   -- Reuse the original deduplication, evidence and provider-update implementation.
   perform billing_post(jsonb_build_object('action','import','version',(select version from billing_revision),'month',m,
    'account',f->'account','source',f->'source','mapping',f->'mapping','rows',f->'rows','digest',f->'digest','covered',false));
   select id into strict bid from billing_batches where digest=f->>'digest' and source=f->>'source' and account=f->>'account';
   perform set_config('billing.action',op,true);
   for choice in select value from jsonb_array_elements(f->'choices') loop
    select * into strict rec from billing_receipts r where (batch=bid and line=(choice->>'line')::int) or
     (r.source=f->>'source' and r.account=f->>'account' and exists(select from jsonb_array_elements(f->'rows') x
       where x->>'decision'='update' and x->>'external'=r.external and x->>'line'=choice->>'line'));
    if choice->>'classification'='confirmed' and (rec.kind<>'payment' or rec.status<>'completed' or nullif(choice->>'household','') is null) then
     raise exception 'Choose a household for each confirmed tuition receipt.';
    end if;
    update billing_receipts set household=nullif(choice->>'household',''),tuition_state=choice->>'classification' where id=rec.id;
    if (choice->>'remember')::boolean and nullif(choice->>'household','') is not null then
     if choice->>'classification'<>'confirmed' then raise exception 'Only remember confirmed tuition matches.'; end if;
     identity_key:=jsonb_build_array(rec.source,rec.account,lower(trim(coalesce(rec.payer,''))),lower(trim(coalesce(rec.identifier,''))),
      lower(trim(coalesce(rec.email,''))),lower(trim(coalesce(rec.phone,''))))::text;
     if concat(rec.payer,rec.identifier,rec.email,rec.phone)<>'' then
      select household into prior_household from billing_household_payers where identity=identity_key;
      if prior_household is not null and prior_household<>choice->>'household' then
       raise exception 'Saved payer belongs to another household. Correct its saved match before remembering a different one.';
      end if;
      insert into billing_household_payers values(identity_key,choice->>'household') on conflict(identity) do update set household=excluded.household;
      update billing_corrections set payer_identity=identity_key,payer_before=prior_household,payer_after=choice->>'household'
       where id=(select max(id) from billing_corrections where receipt=rec.id);
     end if;
    end if;
   end loop;
   -- Only exact, previously confirmed source/account/sender identities qualify.
   update billing_receipts r set household=k.household,tuition_state='confirmed'
    from billing_household_payers k where r.batch=bid and r.tuition_state='review' and r.kind='payment' and r.status='completed'
    and k.identity=jsonb_build_array(r.source,r.account,lower(trim(coalesce(r.payer,''))),lower(trim(coalesce(r.identifier,''))),
      lower(trim(coalesce(r.email,''))),lower(trim(coalesce(r.phone,''))))::text
    and not exists(select from jsonb_array_elements(f->'choices') c where (c->>'line')::int=r.line);
   insert into billing_import_updates(batch,receipt,previous,current_value)
    select bid,r.id,x,to_jsonb(r) from jsonb_array_elements(prior) x join billing_receipts r on r.id=(x->>'id')::uuid;
  end loop;
 else raise exception 'Unknown household action.';
 end if;
 perform set_config('billing.control','off',true);
 perform set_config('billing.status_date','',true);
 return billing_state(m);
end $$;

revoke all on function public.billing_student_status_record(),public.billing_receipt_correction(),
 public.billing_control(jsonb),public.billing_legacy_state(text),public.billing_state(text) from public,anon,authenticated,service_role;
grant execute on function public.billing_control(jsonb),public.billing_state(text) to service_role;
select set_config('billing.control','off',true);
