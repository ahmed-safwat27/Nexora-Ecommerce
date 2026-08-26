"use client";

import { Trash2Icon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { deleteProductAction } from "@/lib/actions/admin.actions";

export function DeleteProductButton({ id, name }: { id: string; name: string }) {
  return (
    <form
      action={deleteProductAction}
      onSubmit={(event) => {
        if (!window.confirm(`Delete ${name}? This removes the product permanently.`)) {
          event.preventDefault();
        }
      }}
    >
      <input type="hidden" name="id" value={id} />
      <Button type="submit" variant="destructive" size="sm" aria-label={`Delete ${name}`}>
        <Trash2Icon />
      </Button>
    </form>
  );
}
