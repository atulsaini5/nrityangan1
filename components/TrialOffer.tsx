import { ArrowRight } from 'lucide-react';

export function TuitionOffer() {
  return <>Get <strong>50% off your first month</strong> of tuition when you enroll.</>;
}

export function TrialOfferLink() {
  return (
    <div className="mt-4 text-rose-900">
      <a href="/trial-class" className="inline-flex items-center gap-2 font-semibold underline underline-offset-4 hover:text-rose-700">
        Book a free trial class <ArrowRight size={16} aria-hidden="true" />
      </a>
      <p className="mt-1 text-sm"><TuitionOffer /></p>
    </div>
  );
}
