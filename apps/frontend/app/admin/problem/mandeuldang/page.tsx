import { FetchErrorFallback } from '@/components/FetchErrorFallback'
import { ErrorBoundary, Suspense } from '@suspensive/react'
import { ProblemCreateContainer } from './_components/ProblemCreateContainer'
import { ProblemCreateContainerSkeleton } from './_components/ProblemCreateSkeletons'

export default function ProblemCreatePage() {
  return (
    <div className="pt-15 bg-color-neutral-99 flex min-w-[1160px] justify-center leading-6 tracking-[-0.03em]">
      <ErrorBoundary fallback={FetchErrorFallback}>
        <Suspense fallback={<ProblemCreateContainerSkeleton />}>
          <ProblemCreateContainer />
        </Suspense>
      </ErrorBoundary>
    </div>
  )
}
