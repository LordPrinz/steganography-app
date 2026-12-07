import Link from "next/link";
import { PageHeader } from "@/components/page-header.tsx";
import { Button } from "@/components/ui/button.tsx";

// Next's built-in 404 page styles itself with inline style="" attributes, which the Content-Security-Policy blocks.
export default function NotFound() {
  return (
    <div className="flex flex-col items-start gap-6">
      <PageHeader
        eyebrow="Error 404 · File missing"
        title="Page not found"
        description={
          <span className="group">
            There is nothing at this address — or it is{" "}
            <span className="redact">hidden very well</span>.
          </span>
        }
      />
      <Button asChild>
        <Link href="/">Back to the start</Link>
      </Button>
    </div>
  );
}
