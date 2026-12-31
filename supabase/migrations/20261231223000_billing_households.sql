-- Household membership can precede a tuition profile. A student may also
-- keep a configured profile after leaving a family. No backfill or ledger writes.
alter table public.billing_profiles
 alter column household drop not null,
 add column membership_only boolean not null default false;
create index billing_profile_household on public.billing_profiles(household);

-- Opening a student in the directory should not load the entire ledger.
create function public.billing_student_household(sid uuid) returns text
 language sql stable security definer set search_path=pg_catalog,public as $$
 select household from billing_profiles where student=sid
$$;
revoke all on function public.billing_student_household(uuid) from public,anon,authenticated;
grant execute on function public.billing_student_household(uuid) to service_role;

create or replace function public.billing_quote(m text) returns jsonb language sql stable set search_path=pg_catalog,public as $$
 with eligible as (
  select p.student,a.rate,a.discount from billing_profiles p
  cross join lateral (select * from billing_rates b where b.student=p.student and effective<=m order by effective desc limit 1) a
  where p.enabled and p.starts<=m and (p.ends is null or p.ends>=m)
   and not(m=any(p.pauses)) and not(m=any(p.holds))
  union all
  select f.student,coalesce(d.rate,15000),0 from billing_starts() f
   left join billing_student_defaults d using(student)
   where f.starts<=m and not exists(select from billing_profiles p where p.student=f.student and not p.membership_only)
 )
 select coalesce(jsonb_agg(to_jsonb(e) order by e.student),'[]') from eligible e join students s on s.id=e.student
 where s.kind='student' and s.status='active'
 and not exists(select from billing_charges c where c.student=e.student and c.month=m and c.category='tuition')
$$;

-- The studio academic year begins in August (see classModel).
create or replace function public.billing_state(m text) returns jsonb language sql stable security definer set search_path=pg_catalog,public as $$
 select jsonb_build_object(
 'version',(select version from billing_revision),'month',m,'quote',billing_quote(m),
 'students',coalesce((select jsonb_agg(to_jsonb(x) order by x.name,x.id) from (
   select s.id,s.display_name name,s.status,s.current_level level,
    coalesce((select rate from billing_student_defaults d where d.student=s.id),15000) default_rate,
    exists(select from student_enrollments e where e.student_id=s.id) has_enrollments,
    (select jsonb_agg(to_jsonb(contact)) from (
      select s.contact_name name,s.contact_email email,s.contact_phone phone
      union select e.contact_name,e.email,e.phone from enrollment_requests e
       where e.student_id=s.id and e.status='approved'
    ) contact where concat(contact.name,contact.email,contact.phone)<>'') contacts,
    array(select distinct c.name||' · '||c.schedule from student_enrollments e join class_sessions c on c.id=e.class_id where e.student_id=s.id
      and left(e.academic_year,4)::int=left(m,4)::int-case when right(m,2)::int<8 then 1 else 0 end) classes
   from students s where kind='student') x),'[]'),
 'profiles',coalesce((select jsonb_agg(to_jsonb(p)||jsonb_build_object('household',coalesce(p.household,''),'starts',coalesce(p.starts,f.starts),
   'enabled',case when p.membership_only then f.starts is not null else p.enabled end,
   'inferred',p.starts is null and f.starts is not null)) from billing_profiles p left join billing_starts() f using(student) where not p.membership_only or p.household is not null),'[]')
   || coalesce((select jsonb_agg(jsonb_build_object('student',f.student,'starts',f.starts,'inferred',true,
     'household','','enabled',true,'ends',null,'pauses','[]'::jsonb,'holds','[]'::jsonb,'notes',''))
      from billing_starts() f where not exists(select from billing_profiles p where p.student=f.student and (not p.membership_only or p.household is not null))),'[]'),
 'households',coalesce((select jsonb_agg(to_jsonb(h)) from billing_households h),'[]'),
 'payers',coalesce((select jsonb_agg(to_jsonb(b) order by b.name,b.id) from billing_payers b
   where exists(select from billing_payer_students l where l.payer=b.id)),'[]'),
 'payerLinks',coalesce((select jsonb_agg(to_jsonb(l) order by l.is_primary desc,l.payer) from billing_payer_students l),'[]'),
 'rates',coalesce((select jsonb_agg(to_jsonb(a) order by effective) from billing_rates a),'[]'),
 'charges',coalesce((select jsonb_agg(to_jsonb(c) order by month) from billing_charges c),'[]'),
 'receipts',coalesce((select jsonb_agg(to_jsonb(r) order by received desc,id) from billing_receipts r),'[]'),
 'allocations',coalesce((select jsonb_agg(to_jsonb(a) order by id) from billing_allocations a),'[]'),
 'periods',coalesce((select jsonb_agg(to_jsonb(p)) from billing_periods p),'[]'),
 'coverage',coalesce((select jsonb_agg(to_jsonb(c)) from billing_coverage c),'[]'),
 'batches',coalesce((select jsonb_agg(to_jsonb(b) order by created desc) from
  (select id,source,account,digest,month,mapping,created from billing_batches) b),'[]'))
$$;


create or replace function public.billing_post(p jsonb) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare
 op text:=p->>'action'; m billing_month:=p->>'month'; sid uuid:=(p->>'student')::uuid;
 h text:=nullif(trim(p->>'household'),''); why text:=trim(p->>'reason');
 src text:=p->>'source'; acct text:=p->>'account'; item jsonb; bid uuid; rec billing_receipts; original billing_receipts;
 remaining bigint; part record; target uuid; new_kind text;
 payer_key uuid; first_payment billing_receipts; primary_contact boolean;
 member_ids uuid[]; removing uuid[];
begin
 if m is null then raise exception 'Choose a month.'; end if;
 update billing_revision set version=version+1 where version=(p->>'version')::bigint;
 if not found then raise exception 'Billing changed. Refresh and review again.' using errcode='40001'; end if;
 perform set_config('billing.action',op,true);
 if op in ('profile','charge','save_payer','link_payer','unlink_payer') or (op='map_payer' and sid is not null) then
  perform 1 from students where id=sid and kind='student' for share;
  if not found then raise exception 'Choose a student.'; end if;
 end if;
 if op in ('save_payer','link_payer','unlink_payer') then
  payer_key:=(p->>'payer_id')::uuid;
  primary_contact:=coalesce((p->>'is_primary')::boolean,false);
  if op='unlink_payer' then
   -- The contact, receipt history and all other student links stay intact.
   delete from billing_payer_students where student=sid and payer=payer_key;
   if not found then raise exception 'Refresh the payer list.'; end if;
  else
   if op='save_payer' then
    if payer_key is null then
     insert into billing_payers(name) values(trim(p->>'name')) returning id into payer_key;
    elsif not exists(select from billing_payer_students where student=sid and payer=payer_key) then
     raise exception 'Select a linked payer to edit.';
    end if;
    update billing_payers set name=trim(p->>'name'),email=trim(coalesce(p->>'email','')),
     phone=trim(coalesce(p->>'phone','')),venmo=trim(coalesce(p->>'venmo','')),method=coalesce(p->>'method',''),
     aliases=array(select distinct trim(a) from jsonb_array_elements_text(p->'aliases') a where trim(a)<>'')
     where id=payer_key;
   elsif not exists(select from billing_payer_students where payer=payer_key) or
     exists(select from billing_payer_students where payer=payer_key and student=sid) then
    raise exception 'Choose another saved payer.';
   end if;
   if primary_contact then
    update billing_payer_students set is_primary=false where student=sid and is_primary and payer<>payer_key;
   end if;
   insert into billing_payer_students(payer,student,relationship,is_primary)
   values(payer_key,sid,trim(coalesce(p->>'relationship','')),primary_contact)
   on conflict(payer,student) do update set relationship=excluded.relationship,is_primary=excluded.is_primary;
  end if;
 elsif op='map_payer' then
  if sid is null and h is null then raise exception 'Choose a student or shared household.'; end if;
  if sid is not null then select household into h from billing_profiles where student=sid; end if;
  -- Use the stored identity, never a browser-supplied name or amount. Only
  -- untouched receipts with exactly the same source, account and payer qualify.
  for target in select value::uuid from jsonb_array_elements_text(p->'receipts') loop
   select * into strict rec from billing_receipts where id=target and kind='payment' and status='completed'
    and recipient is null and household is null and not exists(select from billing_allocations where receipt=target)
    and not exists(select from billing_receipts where linked=target);
   if first_payment.id is null then first_payment:=rec;
   elsif (rec.source,rec.account,lower(trim(rec.payer)),rec.identifier,rec.email,rec.phone)
    is distinct from (first_payment.source,first_payment.account,lower(trim(first_payment.payer)),
     first_payment.identifier,first_payment.email,first_payment.phone) then
    raise exception 'Review one payer group at a time.';
   end if;
   update billing_receipts set household=h,recipient=sid where id=target;
  end loop;
  if first_payment.id is null then raise exception 'Select payments to match.'; end if;
  if (p->>'remember')::boolean then
   if sid is null then
    update billing_households set aliases=array(select distinct a from unnest(aliases||
     array[first_payment.payer,first_payment.identifier,first_payment.email,first_payment.phone]) a where trim(a)<>'')
     where household=h;
   else
    insert into billing_payers(name,method,email,phone,aliases)
    values(coalesce(nullif(first_payment.payer,''),nullif(first_payment.identifier,''),nullif(first_payment.email,''),first_payment.phone),
     case when first_payment.source='Manual' then '' else first_payment.source end,
     coalesce(first_payment.email,''),coalesce(first_payment.phone,''),
     array(select nullif(first_payment.identifier,'') where nullif(first_payment.identifier,'') is not null))
    returning id into payer_key;
    insert into billing_payer_students(payer,student) values(payer_key,sid);
   end if;
  end if;
 elsif op in ('save_household','assign_household') then
  -- Updating a household never reassigns receipts, credits or posted charges.
  -- The revision lock above serializes this edit with matching and tuition.
  if op='save_household' and h is null then raise exception 'Enter a household name.'; end if;
  if (p->>'create')::boolean then
   if h is null or length(h)>120 then raise exception 'Enter a household name up to 120 characters.'; end if;
   if exists(select from billing_households where lower(regexp_replace(trim(household),'[[:space:]]+',' ','g'))=
      lower(regexp_replace(h,'[[:space:]]+',' ','g'))) then
    raise exception 'That household already exists. Select it from the list.';
   end if;
   insert into billing_households(household) values(h);
  elsif h is not null and not exists(select from billing_households where household=h) then
   raise exception 'Choose an existing household.';
  end if;
  if op='save_household' then
   if jsonb_typeof(p->'members') is distinct from 'array' or jsonb_typeof(p->'aliases') is distinct from 'array' then
    raise exception 'Check the member and payer lists.';
   end if;
   member_ids:=array(select distinct value::uuid from jsonb_array_elements_text(p->'members'));
   removing:=array(select student from billing_profiles where household=h and not(student=any(member_ids)));
   update billing_households set aliases=array(select distinct trim(value)
    from jsonb_array_elements_text(p->'aliases') where trim(value)<>'' order by 1) where household=h;
  else
   if sid is null then raise exception 'Select a student.'; end if;
   member_ids:=array[sid];
   removing:='{}';
  end if;
  -- A missing profile means the first attributed payment determines tuition.
  -- Keep that behavior even when a membership is created before payment.
  perform 1 from students where id=any(member_ids) and kind='student' for share;
  if exists(select from unnest(member_ids) u(id) where not exists(
    select from students where id=u.id and kind='student')) then raise exception 'Choose a student.'; end if;
  if exists(select from billing_profiles where student=any(member_ids) and household is not null
     and household is distinct from h and not coalesce((p->'moves') ? student::text,false)) then
   raise exception 'Confirm moving the student from the existing household.';
  end if;
  update billing_profiles set household=null where student=any(removing);
  insert into billing_profiles(student,household,enabled,pauses,notes,holds,membership_only)
    select id,h,false,'{}','','{}',true from unnest(member_ids) u(id)
   on conflict(student) do update set household=excluded.household
    where billing_profiles.household is distinct from excluded.household;
 elsif op='profile' then
  if exists(select from jsonb_array_elements_text(p->'holds') as hld(value)
   where exists(select from billing_periods where month=hld.value and finalized)
    or exists(select from billing_charges where student=sid and category='tuition' and month=hld.value)) then
   raise exception 'Review months must be open and have no posted tuition.';
  end if;
  if h is not null then
   if not exists(select from billing_households where household=h) and exists(select from billing_households
    where lower(regexp_replace(trim(household),'[[:space:]]+',' ','g'))=lower(regexp_replace(h,'[[:space:]]+',' ','g'))) then
    raise exception 'That household already exists. Select it from the list.';
   end if;
   insert into billing_households(household) values(h) on conflict do nothing;
  end if;
  insert into billing_profiles(student,household,enabled,starts,ends,pauses,notes,holds)
   values(sid,h,(p->>'enabled')::boolean,nullif(p->>'starts',''),nullif(p->>'ends',''),
   array(select jsonb_array_elements_text(p->'pauses'))::billing_month[],coalesce(p->>'notes',''),
   array(select jsonb_array_elements_text(p->'holds'))::billing_month[])
  on conflict(student) do update set household=h,membership_only=false,enabled=excluded.enabled,starts=excluded.starts,ends=excluded.ends,
   pauses=excluded.pauses,notes=excluded.notes,holds=excluded.holds;
  if p->>'effective' is not null then
   insert into billing_rates values(sid,p->>'effective',(p->>'rate')::integer,(p->>'discount')::integer)
   on conflict(student,effective) do update set rate=excluded.rate,discount=excluded.discount;
  end if;
  if (p->>'enabled')::boolean and not exists(select from billing_rates where student=sid and effective<=p->>'starts') then
   raise exception 'Enter a rate effective by the start month.';
  end if;
 elsif op='aliases' then
  update billing_households set aliases=array(select distinct trim(a) from jsonb_array_elements_text(p->'aliases') a where trim(a)<>'') where household=h;
  if not found then raise exception 'Choose an existing household.'; end if;
 elsif op='generate' then
  perform billing_open(m);
  perform 1 from students where id in (select student from billing_profiles) for share;
  if billing_quote(m) is distinct from p->'quote' then raise exception 'Tuition preview changed. Refresh and review again.'; end if;
  insert into billing_charges(student,month,category,rate,discount,due_on)
   select student,m,'tuition',rate,discount,nullif(p->>'due_on','')::date from jsonb_to_recordset(p->'quote') as x(student uuid,rate int,discount int);
 elsif op='charge' then
  if p->>'category'='tuition' then raise exception 'Use tuition preview.'; end if;
  insert into billing_charges(student,month,category,rate,as_of,notes)
   values(sid,m,p->>'category',(p->>'rate')::integer,nullif(p->>'as_of','')::date,coalesce(p->>'notes',''));
 elsif op='manual' then
  insert into billing_receipts(source,account,received,payer,memo,currency,gross,fee,net,kind,status,household)
   values('Manual',acct,(p->>'received')::date,p->>'payer',p->>'memo','USD',(p->>'gross')::int,(p->>'fee')::int,
    (p->>'gross')::int-(p->>'fee')::int,'payment','completed',h);
 elsif op in ('import','none','cover') then
  if op='import' then
   insert into billing_batches(source,account,month,digest,mapping,evidence)
   values(src,acct,m,p->>'digest',p->'mapping',p->'rows') returning id into bid;
   for item in select * from jsonb_array_elements(p->'rows') loop
    if item->>'decision'='skip' then continue; end if;
    if item->>'decision'='update' then
     update billing_receipts set status=item->>'status',fee=coalesce((item->>'fee')::int,fee),
       email=coalesce(nullif(email,''),item->>'email'),phone=coalesce(nullif(phone,''),item->>'phone'),
       net=coalesce((item->>'net')::int,net),received=(item->>'received')::date,original=item->>'original',zone=item->>'zone',
       kind=case when kind in ('duplicate','excluded','transfer','review') then kind else item->>'kind' end
      where source=src and account=acct and external=item->>'external' and status='pending'
       and gross=(item->>'gross')::int and currency=item->>'currency';
     if not found then raise exception 'Review changed provider activity.'; end if;
    else
     insert into billing_receipts(batch,line,source,account,external,related,fingerprint,received,original,zone,payer,identifier,
      memo,type,status,currency,gross,fee,net,kind,reason,email,phone)
     values(bid,(item->>'line')::int,src,acct,item->>'external',item->>'related',item->>'fingerprint',
       (item->>'received')::date,item->>'original',item->>'zone',item->>'payer',item->>'identifier',
       item->>'memo',item->>'type',item->>'status',item->>'currency',(item->>'gross')::int,(item->>'fee')::int,
       (item->>'net')::int,item->>'kind',item->>'reason',item->>'email',item->>'phone');
    end if;
   end loop;
  elsif op='cover' then
   if not exists(select from billing_receipts where source=src and account=acct and to_char(received,'YYYY-MM')=m) then
    raise exception 'Import activity for this month first.';
   end if;
  elsif exists(select from billing_receipts where source=src and account=acct and to_char(received,'YYYY-MM')=m
    and kind not in ('excluded','transfer')) then
    raise exception 'Activity already exists for this account.';
  end if;
  if op in ('none','cover') or (p->>'covered')::boolean then
   insert into billing_coverage values(m,src,acct,case when op='none' then 'none' else 'imported' end)
    on conflict(month,source,account) do update set activity=excluded.activity;
  end if;
 elsif op='match_many' then
  for item in select * from jsonb_array_elements(p->'items') loop
   target:=(item->>'recipient')::uuid;
   perform 1 from students where id=target and kind='student' for share;
   if not found then raise exception 'Review the selected student.'; end if;
   update billing_receipts set recipient=target,household=(select household from billing_profiles where student=target)
    where id=(item->>'receipt')::uuid and kind='payment' and status='completed'
    and recipient is null and household is null and not exists(select from billing_allocations where receipt=billing_receipts.id);
   if not found then raise exception 'Refresh and review the selected receipts.'; end if;
  end loop;
 elsif op='match' then
  target:=nullif(p->>'recipient','')::uuid;
  if target is not null then
   perform 1 from students where id=target and kind='student' for share;
   if not found then raise exception 'Choose a student.'; end if;
   if h is null then select household into h from billing_profiles where student=target;
   elsif exists(select from billing_profiles where student=target and household<>h) then
    raise exception 'Choose the student’s household or clear the student selection.';
   end if;
  end if;
  update billing_receipts set household=h,recipient=target where id=(p->>'receipt')::uuid and kind='payment' and status='completed' returning * into strict rec;
  if (p->>'remember')::boolean and h is not null then
   update billing_households set aliases=array(select distinct a from unnest(aliases||array[coalesce(nullif(rec.identifier,''),nullif(rec.email,''),nullif(rec.phone,''),rec.payer)]) a where trim(a)<>'')
    where household=h;
  end if;
 elsif op='classify' then
  new_kind:=p->>'kind';
  select * into strict rec from billing_receipts where id=(p->>'receipt')::uuid;
  if new_kind not in ('payment','transfer','excluded','refund') or coalesce(why,'')=''
   or (rec.kind='invalid' and new_kind<>'excluded') or rec.linked is not null
   or exists(select from billing_allocations where receipt=rec.id group by charge having sum(cents)<>0)
   or exists(select from billing_receipts where linked=rec.id) then
   raise exception 'Check reason, reverse allocations or resolve the original entry first.';
  end if;
  update billing_receipts set kind=new_kind,reason=why where id=rec.id;
 elsif op='allocate' then
  for item in select * from jsonb_array_elements(p->'items') loop
   insert into billing_allocations(receipt,charge,cents,reason)
    values((item->>'receipt')::uuid,(item->>'charge')::uuid,(item->>'cents')::int,coalesce(why,''));
  end loop;
 elsif op='refund' then
  select * into strict rec from billing_receipts where id=(p->>'receipt')::uuid and kind='refund' and linked is null and status='completed';
  target:=(p->>'original')::uuid;
  select * into strict original from billing_receipts where id=target and kind='payment' and status='completed';
  -- Consume unallocated funds first. Append compensating entries newest first.
  remaining:=(select coalesce(sum(cents),0) from billing_allocations where receipt=target)
   -original.gross-rec.gross-(select coalesce(sum(gross),0) from billing_receipts where linked=target);
  for part in select charge,sum(cents) amount from billing_allocations where receipt=target
    group by charge having sum(cents)>0 order by max(id) desc loop
   exit when remaining<=0;
   insert into billing_allocations(receipt,charge,cents,adjustment,reason)
    values(target,part.charge,-least(remaining,part.amount),rec.id,'Refund or reversal');
   remaining:=remaining-part.amount;
  end loop;
  update billing_receipts set linked=target where id=rec.id;
 elsif op in ('finalize','reopen') then
  if (op='reopen') is distinct from exists(select from billing_periods where month=m and finalized) then
   raise exception 'Check the current month status.';
  end if;
  if op='finalize' then
   perform 1 from students where id in (select student from billing_profiles) for share;
   if billing_quote(m)<>'[]'::jsonb or exists(select from billing_profiles where m=any(holds)) or
     (select count(distinct source) from billing_coverage where month=m and activity<>'missing')<>3 then
    raise exception 'Review tuition and source coverage before finalizing.';
   end if;
  end if;
  insert into billing_periods values(m,op='finalize',why)
   on conflict(month) do update set finalized=excluded.finalized,reason=excluded.reason;
 else raise exception 'Unknown billing action.';
 end if;
 return billing_state(m);
end $$;


-- CREATE OR REPLACE retains the prior service-only grants.
revoke all on function public.billing_quote(text),public.billing_state(text),public.billing_post(jsonb) from public,anon,authenticated;
grant execute on function public.billing_state(text),public.billing_post(jsonb) to service_role;
