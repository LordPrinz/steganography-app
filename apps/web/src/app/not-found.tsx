import Link from "next/link";
import { PageHeader } from "@/components/page-header.tsx";
import { Button } from "@/components/ui/button.tsx";

// Next's built-in 404 page styles itself with inline style="" attributes, which the Content-Security-Policy blocks.
export default function NotFound() {
  return (
    <div className="flex flex-col items-start gap-6">
      <PageHeader title="Page not found" description="There is nothing at this address." />
      <Button asChild>
        <Link href="/">Back to the start</Link>
      </Button>
    </div>
  );
}
