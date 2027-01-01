-- Reuse exact student receipt matches and support atomic one-click roster status changes.
create or replace function public.billing_receipt_correction() returns trigger language plpgsql set search_path=pg_catalog,public as $$
begin
 if (old.household,old.tuition_state,old.note,old.linked,old.kind,old.recipient) is distinct from (new.household,new.tuition_state,new.note,new.linked,new.kind,new.recipient) then
  insert into billing_corrections(receipt,previous,current_value,reason)
   values(new.id,jsonb_build_object('household',old.household,'tuition_state',old.tuition_state,'note',old.note,'linked',old.linked,'kind',old.kind,'recipient',old.recipient),
    jsonb_build_object('household',new.household,'tuition_state',new.tuition_state,'note',new.note,'linked',new.linked,'kind',new.kind,'recipient',new.recipient),
    coalesce(nullif(current_setting('billing.reason',true),''),current_setting('billing.action',true),'correction'));
 end if;
 return null;
end $$;

create or replace function public.billing_control(p jsonb) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare
 op text:=p->>'action'; m billing_month:=p->>'month'; h text:=nullif(p->>'household','');
 sid uuid:=nullif(p->>'student','')::uuid; rec billing_receipts; orig billing_receipts;
 f jsonb; choice jsonb; bid uuid; undo billing_corrections; identity_key text; prior jsonb; upd record; restoring boolean;
 correction_id bigint; next_correction bigint; prior_household text; recipient_id uuid:=nullif(p->>'recipient','')::uuid;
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
  if h is not null and not exists(select from billing_households where household=h) then raise exception 'Choose a household.'; end if;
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
 elsif op='control_status_many' then
  if jsonb_typeof(p->'items')<>'array' or jsonb_array_length(p->'items')=0 or jsonb_array_length(p->'items')>500 then raise exception 'Choose students.'; end if;
  if (p->>'effective')::date is null or (p->>'effective')::date>today then raise exception 'Choose an effective date through today.'; end if;
  perform set_config('billing.status_date',p->>'effective',true);
  for choice in select value from jsonb_array_elements(p->'items') order by value->>'student' loop
   sid:=(choice->>'student')::uuid;
   perform 1 from students where id=sid and kind='student' and version=(choice->>'version')::int for update;
   if not found then raise exception 'Student changed. Refresh and review again.' using errcode='40001'; end if;
   if choice->>'status' not in ('active','inactive') then raise exception 'Choose a status.'; end if;
   if exists(select from billing_status_history where student=sid and not baseline and effective>(p->>'effective')::date) then raise exception 'Use a date on or after the last status change.'; end if;
   if (select status from students where id=sid) is distinct from choice->>'status' then
    insert into student_changes(student_id,previous_record) values(sid,student_detail(sid));
    update students set status=choice->>'status',version=version+1,updated_at=now() where id=sid;
   end if;
  end loop;
 elsif op='control_manual' then
  if recipient_id is not null and not exists(select from students where id=recipient_id and kind='student') then raise exception 'Choose a student.'; end if;
  insert into billing_receipts(source,account,received,payer,memo,currency,gross,kind,status,household,tuition_state,recipient)
   values('Manual',p->>'method',(p->>'received')::date,coalesce((select display_name from billing_households where household=h),h),
    coalesce(p->>'note',''),'USD',(p->>'amount')::int,'payment','completed',h,'confirmed',recipient_id);
  if h is null and recipient_id is null then raise exception 'Choose a student or household.'; end if;
 elsif op='control_correct' then
  select * into strict rec from billing_receipts where id=(p->>'receipt')::uuid;
  select max(id) into correction_id from billing_corrections where receipt=rec.id;
  if recipient_id is not null and not exists(select from students where id=recipient_id and kind='student') then raise exception 'Choose a student.'; end if;
  if coalesce(trim(p->>'reason'),'')='' then raise exception 'Add a short correction reason.'; end if;
  if p->>'classification'='confirmed' and not (
   ((h is not null or recipient_id is not null) and rec.kind in ('payment','review','duplicate') and rec.status='completed' and rec.gross>0 and rec.received is not null and rec.currency='USD') or
   (rec.kind='refund' and rec.linked is not null and rec.status='completed')) then
   raise exception 'Choose a household and a completed incoming USD payment, or a linked refund.';
  end if;
  update billing_receipts set household=h,recipient=recipient_id,tuition_state=p->>'classification',note=coalesce(p->>'note',''),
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
    prior:=jsonb_build_object('household',rec.household,'tuition_state',rec.tuition_state,'note',rec.note,'linked',rec.linked,'kind',rec.kind,'recipient',rec.recipient);
    insert into billing_corrections(receipt,previous,current_value,reason) values(rec.id,prior,prior,p->>'reason') returning id into next_correction;
   end if;
   update billing_corrections set payer_identity=identity_key,payer_before=prior_household,payer_after=h where id=next_correction;
  end if;
 elsif op='control_payer' then
  if h is null then delete from billing_household_payers where identity=p->>'identity';
  else update billing_household_payers set household=h where identity=p->>'identity'; end if;
  if not found then raise exception 'Refresh the saved payer matches.'; end if;
 elsif op='control_refund' then
  select * into strict orig from billing_receipts where id=(p->>'original')::uuid and kind='payment' and status='completed' and tuition_state not in ('not_tuition','ignored') and (household is not null or recipient is not null);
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
  if (jsonb_build_object('household',rec.household,'tuition_state',rec.tuition_state,'note',rec.note,'linked',rec.linked,'kind',rec.kind)||case when undo.current_value ? 'recipient' then jsonb_build_object('recipient',rec.recipient) else '{}'::jsonb end)<>undo.current_value then
   raise exception 'This payment changed again. Review its current details before correcting.';
  end if;
  select max(id) into correction_id from billing_corrections where receipt=rec.id;
  update billing_receipts set household=undo.previous->>'household',tuition_state=undo.previous->>'tuition_state',
    recipient=case when undo.previous ? 'recipient' then (undo.previous->>'recipient')::uuid else recipient end,note=undo.previous->>'note',linked=(undo.previous->>'linked')::uuid,kind=undo.previous->>'kind' where id=rec.id;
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
    recipient=(prior->>'recipient')::uuid,note=prior->>'note',linked=(prior->>'linked')::uuid where id=upd.receipt;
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
    if choice->>'classification'='confirmed' and (rec.kind<>'payment' or rec.status<>'completed' or (nullif(choice->>'household','') is null and nullif(choice->>'recipient','') is null)) then
     raise exception 'Choose a household for each confirmed tuition receipt.';
    end if;
    update billing_receipts set household=nullif(choice->>'household',''),recipient=nullif(choice->>'recipient','')::uuid,tuition_state=choice->>'classification' where id=rec.id;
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

revoke all on function public.billing_control(jsonb),public.billing_receipt_correction() from public,anon,authenticated;
grant execute on function public.billing_control(jsonb) to service_role;
