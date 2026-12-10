import React from "react";
import { cn } from "@/lib/utils";

function Skeleton({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return <div className={cn("sdr-skeleton rounded-md", className)} {...props} />;
}

export { Skeleton };
