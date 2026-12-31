-- The service role has execute-only access. All writes serialize on the revision
-- row. Every successful change advances the revision in the same transaction.
create domain public.billing_month as text check (value ~ '^20[0-9]{2}-(0[1-9]|1[0-2])$');
create table public.billing_revision (singleton boolean primary key check(singleton), version bigint not null);
insert into public.billing_revision values(true,0);
create table public.billing_households (
 household text primary key check(length(trim(household)) between 1 and 120),
 aliases text[] not null default '{}'
);
create table public.billing_payers (
 id uuid primary key default gen_random_uuid(),
 name text not null check(length(trim(name)) between 1 and 250),
 aliases text[] not null default '{}', email text not null default '',
 phone text not null default '', venmo text not null default '',
 method text not null default '' check(method in ('','Zelle','Venmo','PayPal','Cash','Check','Other')),
 check(length(email)<=254 and length(phone)<=40 and length(venmo)<=100 and cardinality(aliases)<=50)
);
create table public.billing_payer_students (
 payer uuid references public.billing_payers, student uuid references public.students,
 relationship text not null default '' check(length(relationship)<=100),
 is_primary boolean not null default false, primary key(payer,student)
);
create unique index billing_one_primary on public.billing_payer_students(student) where is_primary;
create table public.billing_profiles (
 student uuid primary key references public.students, household text not null references public.billing_households,
 enabled boolean not null, starts billing_month, ends billing_month check(ends>=starts),
 pauses billing_month[] not null, notes text not null, holds billing_month[] not null,
 check(not enabled or starts is not null), check(not (pauses && holds))
);
create table public.billing_rates (
 student uuid references public.billing_profiles, effective billing_month,
 rate integer not null check(rate>0), discount integer not null check(discount between 0 and rate),
 primary key(student,effective)
);
create table public.billing_charges (
 id uuid primary key default gen_random_uuid(), student uuid not null references public.students,
 month billing_month not null, category text not null check(category in ('tuition','opening','costume','exam','recital','other')),
 rate integer not null check(rate>0), discount integer not null default 0 check(discount between 0 and rate),
 as_of date, due_on date, notes text not null default '',
 check(category<>'opening' or (as_of is not null and to_char(as_of,'YYYY-MM')=month))
);
create unique index billing_tuition_once on public.billing_charges(student,month) where category='tuition';
create table public.billing_batches (
 id uuid primary key default gen_random_uuid(), source text not null check(source in ('PayPal','Venmo','Zelle')),
 account text not null check(length(trim(account)) between 1 and 100), digest text not null,
 month billing_month not null, mapping jsonb not null, evidence jsonb not null, created timestamptz not null default now(),
 unique(source,account,digest)
);
create table public.billing_coverage (
 month billing_month, source text check(source in ('PayPal','Venmo','Zelle')), account text check(length(trim(account)) between 1 and 100),
 activity text not null check(activity in ('imported','none','missing')), primary key(month,source,account)
);
create table public.billing_receipts (
 id uuid primary key default gen_random_uuid(), batch uuid references public.billing_batches, line integer,
 source text not null check(source in ('PayPal','Venmo','Zelle','Manual')), account text not null,
 external text, related text, fingerprint text, received date, original text, zone text, payer text, identifier text,
 memo text, type text, status text not null check(status in ('completed','pending','failed','cancelled','unknown')),
 currency text, gross integer, fee integer, net integer,
 kind text not null check(kind in ('payment','transfer','excluded','refund','review','duplicate','invalid')),
 reason text not null default '', household text references public.billing_households,
 linked uuid references public.billing_receipts,
 email text, phone text, recipient uuid references public.students,
 unique(source,account,external), unique(batch,line),
 check(kind not in ('payment','refund') or
  (received is not null and currency is not distinct from 'USD' and gross is not null and
   case when kind='payment' then gross>0 else gross<0 end and
   (fee is null or net is null or net=gross-fee))),
 check(kind not in ('excluded','transfer') or length(trim(reason))>0),
 check(linked is null or (kind='refund' and status='completed'))
);
create table public.billing_allocations (
 id bigint generated always as identity primary key, receipt uuid not null references public.billing_receipts,
 charge uuid not null references public.billing_charges, cents integer not null check(cents<>0),
 adjustment uuid references public.billing_receipts, reason text not null default '', created timestamptz not null default now(),
 check(cents>0 or length(trim(reason))>0)
);
create index billing_by_receipt on public.billing_allocations(receipt);
create index billing_by_charge on public.billing_allocations(charge);
create index billing_by_original on public.billing_receipts(linked);
create index billing_receipt_date on public.billing_receipts(received,source,account);
create table public.billing_periods (month billing_month primary key, finalized boolean not null, reason text not null check(length(trim(reason))>0));
create table public.billing_audit (
 id bigint generated always as identity primary key, at timestamptz not null default now(),
 actor text not null default 'shared admin', action text not null, entity text not null, previous jsonb, current_value jsonb
);

create function public.billing_open(m text) returns void language plpgsql set search_path=pg_catalog,public as $$
begin
 if exists(select from billing_periods where month=m and finalized) then
  raise exception 'Reopen % before changing its activity.',m;
 end if;
end $$;

create function public.billing_record() returns trigger language plpgsql set search_path=pg_catalog,public as $$
declare r billing_receipts; c billing_charges; used bigint;
begin
 if tg_table_name='billing_charges' or tg_table_name='billing_coverage' or tg_table_name='billing_batches' then
  perform billing_open(new.month);
 elsif tg_table_name='billing_receipts' then
  perform billing_open(to_char(new.received,'YYYY-MM'));
  perform billing_open((select month from billing_batches where id=new.batch));
  -- New activity invalidates an earlier declaration of no activity.
  if new.kind not in ('transfer','excluded') then
   update billing_coverage set activity='missing' where month=to_char(new.received,'YYYY-MM')
    and source=new.source and account=new.account and activity='none';
  end if;
  if tg_op='UPDATE' then perform billing_open(to_char(old.received,'YYYY-MM')); end if;
  if new.linked is not null then
   select * into strict r from billing_receipts where id=new.linked and kind='payment' and status='completed';
   perform billing_open(to_char(r.received,'YYYY-MM'));
   if r.gross+(select sum(gross) from billing_receipts where linked=r.id)<0 then raise exception 'Refund exceeds original payment.'; end if;
  end if;
 elsif tg_table_name='billing_allocations' then
  select * into strict r from billing_receipts where id=new.receipt and kind='payment' and status='completed';
  select * into strict c from billing_charges where id=new.charge;
  perform billing_open(c.month);
  perform billing_open(to_char(r.received,'YYYY-MM'));
  select sum(cents) into used from billing_allocations where receipt=r.id;
  if used>r.gross+coalesce((select sum(gross) from billing_receipts where linked=r.id),0)
     or (select sum(cents) from billing_allocations where charge=c.id)>c.rate-c.discount
     or (select sum(cents) from billing_allocations where receipt=r.id and charge=c.id)<0 then
    raise exception 'Allocation exceeds available payment or balance.';
  end if;
 end if;
 insert into billing_audit(action,entity,previous,current_value)
 values(current_setting('billing.action'),tg_table_name,to_jsonb(old),to_jsonb(new));
 return null;
end $$;

do $$
declare t text;
begin
 foreach t in array array['billing_revision','billing_households','billing_payers','billing_payer_students','billing_profiles','billing_rates','billing_charges',
 'billing_batches','billing_receipts','billing_allocations','billing_periods','billing_coverage','billing_audit'] loop
  execute format('alter table public.%I enable row level security',t);
  execute format('revoke all on public.%I from public,anon,authenticated,service_role',t);
  if t not in ('billing_revision','billing_audit') then
   execute format('create trigger billing_record after insert or update or delete on public.%I for each row execute function public.billing_record()',t);
  end if;
 end loop;
end $$;

create function public.billing_quote(m text) returns jsonb language sql stable set search_path=pg_catalog,public as $$
 select coalesce(jsonb_agg(jsonb_build_object('student',p.student,'rate',a.rate,'discount',a.discount) order by p.student),'[]')
 from billing_profiles p join students s on s.id=p.student
 cross join lateral (select * from billing_rates b where b.student=p.student and effective<=m order by effective desc limit 1) a
 where s.kind='student' and s.status='active' and p.enabled and p.starts<=m and (p.ends is null or p.ends>=m)
 and not(m=any(p.pauses)) and not(m=any(p.holds))
 and not exists(select from billing_charges c where c.student=p.student and month=m and category='tuition')
$$;

create function public.billing_state(m text) returns jsonb language sql stable security definer set search_path=pg_catalog,public as $$
 select jsonb_build_object(
 'version',(select version from billing_revision),'month',m,'quote',billing_quote(m),
 'students',coalesce((select jsonb_agg(to_jsonb(x) order by x.name,x.id) from (
   select s.id,s.display_name name,s.status,s.current_level level,
    (select jsonb_agg(to_jsonb(contact)) from (
      select s.contact_name name,s.contact_email email,s.contact_phone phone
      union select e.contact_name,e.email,e.phone from enrollment_requests e
       where e.student_id=s.id and e.status='approved'
    ) contact where concat(contact.name,contact.email,contact.phone)<>'') contacts,
    array(select distinct c.name||' · '||c.schedule from student_enrollments e join class_sessions c on c.id=e.class_id where e.student_id=s.id) classes
   from students s where kind='student') x),'[]'),
 'profiles',coalesce((select jsonb_agg(to_jsonb(p)) from billing_profiles p),'[]'),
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

create function public.billing_post(p jsonb) returns jsonb language plpgsql security definer set search_path=pg_catalog,public as $$
declare
 op text:=p->>'action'; m billing_month:=p->>'month'; sid uuid:=(p->>'student')::uuid;
 h text:=nullif(trim(p->>'household'),''); why text:=trim(p->>'reason');
 src text:=p->>'source'; acct text:=p->>'account'; item jsonb; bid uuid; rec billing_receipts; original billing_receipts;
 remaining bigint; part record; target uuid; new_kind text;
 payer_key uuid; first_payment billing_receipts; primary_contact boolean;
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
 elsif op='profile' then
  if exists(select from jsonb_array_elements_text(p->'holds') as hld(value)
   where exists(select from billing_periods where month=hld.value and finalized)
    or exists(select from billing_charges where student=sid and category='tuition' and month=hld.value)) then
   raise exception 'Review months must be open and have no posted tuition.';
  end if;
  insert into billing_households(household) values(h) on conflict do nothing;
  insert into billing_profiles values(sid,h,(p->>'enabled')::boolean,nullif(p->>'starts',''),nullif(p->>'ends',''),
   array(select jsonb_array_elements_text(p->'pauses'))::billing_month[],coalesce(p->>'notes',''),
   array(select jsonb_array_elements_text(p->'holds'))::billing_month[])
  on conflict(student) do update set household=h,enabled=excluded.enabled,starts=excluded.starts,ends=excluded.ends,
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

revoke all on function public.billing_record(),public.billing_open(text),public.billing_quote(text),
 public.billing_state(text),public.billing_post(jsonb) from public,anon,authenticated,service_role;
grant execute on function public.billing_state(text),public.billing_post(jsonb) to service_role;
