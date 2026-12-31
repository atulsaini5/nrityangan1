-- Freeze the existing student cohort without enabling tuition or creating debt.
create table public.billing_student_defaults(
 student uuid primary key references public.students on delete cascade,
 rate integer not null check(rate>0)
);
alter table public.billing_student_defaults enable row level security;
revoke all on public.billing_student_defaults from public,anon,authenticated,service_role;
insert into public.billing_student_defaults select id,12500 from public.students where kind='student';

-- Derive starts from actual student shares. Corrections and full refunds can
-- move the date. An explicit profile always wins, even if tuition is disabled.
create function public.billing_starts() returns table(student uuid,starts text)
language sql stable set search_path=pg_catalog,public as $$
 with shares as (
   select a.receipt,c.student,sum(a.cents) amount from billing_allocations a
    join billing_charges c on c.id=a.charge group by a.receipt,c.student
 ), attributed as (
   select receipt,student from shares where amount>0
   union all
   select r.id,r.recipient from billing_receipts r where r.recipient is not null
    and r.gross+coalesce((select sum(gross) from billing_receipts where linked=r.id),0)>
        coalesce((select sum(amount) from shares where receipt=r.id),0)
 )
 select a.student,to_char(min(r.received),'YYYY-MM') from attributed a join billing_receipts r on r.id=a.receipt
 where r.kind='payment' and r.status='completed' group by a.student
$$;
revoke all on function public.billing_starts() from public,anon,authenticated,service_role;

create or replace function public.billing_quote(m text) returns jsonb language sql stable set search_path=pg_catalog,public as $$
 with eligible as (
  select p.student,a.rate,a.discount from billing_profiles p
  cross join lateral (select * from billing_rates b where b.student=p.student and effective<=m order by effective desc limit 1) a
  where p.enabled and p.starts<=m and (p.ends is null or p.ends>=m)
   and not(m=any(p.pauses)) and not(m=any(p.holds))
  union all
  select f.student,coalesce(d.rate,15000),0 from billing_starts() f
   left join billing_student_defaults d using(student)
   where f.starts<=m and not exists(select from billing_profiles p where p.student=f.student)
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
 'profiles',coalesce((select jsonb_agg(to_jsonb(p)||jsonb_build_object('starts',coalesce(p.starts,f.starts),
   'inferred',p.starts is null and f.starts is not null)) from billing_profiles p left join billing_starts() f using(student)),'[]')
   || coalesce((select jsonb_agg(jsonb_build_object('student',f.student,'starts',f.starts,'inferred',true,
     'household','','enabled',true,'ends',null,'pauses','[]'::jsonb,'holds','[]'::jsonb,'notes',''))
      from billing_starts() f where not exists(select from billing_profiles p where p.student=f.student)),'[]'),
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


-- Reuse the serialized posting routine for each file, retaining its evidence,
-- period locks and revision check. Apply only the lines confirmed in this save.
create function public.billing_import(p jsonb) returns jsonb language plpgsql
security definer set search_path=pg_catalog,public as $$
declare
 m billing_month:=p->>'month'; rev bigint:=(p->>'version')::bigint;
 f jsonb; choice jsonb; part jsonb; raw_row jsonb; bid uuid; rec billing_receipts;
 sid uuid; target billing_charges; payer_key uuid; posted boolean:=false;
begin
 if m is null then raise exception 'Choose a month.'; end if;
 if p->>'action'='manual' then
   update billing_revision set version=version+1 where version=rev;
   if not found then raise exception 'Refresh before editing.' using errcode='40001'; end if;
   perform set_config('billing.action','manual',true);
   sid:=(p->>'student')::uuid;
   perform 1 from students where id=sid and kind='student' for share;
   if not found then raise exception 'Choose a student.'; end if;
   insert into billing_receipts(source,account,received,payer,memo,currency,gross,fee,net,kind,status,recipient,household)
    values('Manual',p->>'account',(p->>'received')::date,p->>'payer',p->>'memo','USD',(p->>'gross')::int,
      (p->>'fee')::int,(p->>'gross')::int-(p->>'fee')::int,'payment','completed',sid,
      (select household from billing_profiles where student=sid)) returning * into rec;
   if p->>'charge' is not null then
    select * into strict target from billing_charges where id=(p->>'charge')::uuid and student=sid and category='tuition';
    insert into billing_allocations(receipt,charge,cents) values(rec.id,target.id,rec.gross);
   end if;
   return billing_state(m);
 end if;
 for f in select value from jsonb_array_elements(p->'files') loop
   perform billing_post(jsonb_build_object('action','import','version',rev,'month',m,
    'account',f->'account','source',f->'source','mapping',f->'mapping','rows',f->'rows','digest',f->'digest','covered',false));
   rev:=rev+1;
   posted:=true;
   select id into strict bid from billing_batches where digest=f->>'digest' and source=f->>'source' and account=f->>'account';
   perform set_config('billing.action','review_import',true);
   for choice in select value from jsonb_array_elements(f->'choices') loop
    select value into strict raw_row from jsonb_array_elements(f->'rows')
     where value->>'line'=choice->>'line' and value->>'decision' in ('insert','update')
       and value->>'kind'='payment' and value->>'status'='completed';
    select * into strict rec from billing_receipts r where r.kind='payment' and r.status='completed'
     and r.recipient is null and r.household is null
     and ((raw_row->>'decision'='insert' and r.batch=bid and r.line=(choice->>'line')::int)
      or (raw_row->>'decision'='update' and r.source=f->>'source' and r.account=f->>'account' and r.external=raw_row->>'external'));
    sid:=(choice->>'student')::uuid;
    if sid is not null then
     perform 1 from students where id=sid and kind='student' for share;
     if not found then raise exception 'Check selected student.'; end if;
     update billing_receipts set recipient=sid,household=(select household from billing_profiles where student=sid)
      where id=rec.id;
     if (choice->>'remember')::boolean then
      if coalesce(nullif(rec.payer,''),nullif(rec.identifier,''),nullif(rec.email,''),nullif(rec.phone,'')) is null
       then raise exception 'No payer details to remember.'; end if;
      if not exists(select from billing_payers b join billing_payer_students l on l.payer=b.id
       where l.student=sid and b.method=rec.source and lower(b.name)=lower(rec.payer)
       and b.email=coalesce(rec.email,'') and b.phone=coalesce(rec.phone,'')
       and (coalesce(rec.identifier,'')='' or rec.identifier=any(b.aliases))) then
       insert into billing_payers(name,method,email,phone,aliases)
        values(coalesce(nullif(rec.payer,''),nullif(rec.identifier,''),nullif(rec.email,''),rec.phone),
        rec.source,coalesce(rec.email,''),coalesce(rec.phone,''),
        array(select rec.identifier where coalesce(rec.identifier,'')<>'')) returning id into payer_key;
       insert into billing_payer_students(payer,student) values(payer_key,sid);
      end if;
     end if;
    end if;
    for part in select value from jsonb_array_elements(choice->'parts') loop
     select * into strict target from billing_charges where id=(part->>'charge')::uuid
       and category='tuition' and (sid is null or student=sid);
     if (part->>'cents')::int<=0 then raise exception 'Enter a positive amount.'; end if;
     insert into billing_allocations(receipt,charge,cents) values(rec.id,target.id,(part->>'cents')::int);
    end loop;
    if sid is null and (select coalesce(sum(cents),0) from billing_allocations where receipt=rec.id)<>rec.gross
      then raise exception 'Assign the entire family payment or leave it for review.'; end if;
   end loop;
 end loop;
 if not posted then raise exception 'All statements are already saved.'; end if;
 return billing_state(m);
end $$;
revoke all on function public.billing_import(jsonb),public.billing_state(text) from public,anon,authenticated,service_role;
grant execute on function public.billing_import(jsonb),public.billing_state(text) to service_role;
