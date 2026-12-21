"use client";

import { useT } from "@/components/shared/locale-provider";
import { formatMessage } from "@/lib/i18n";

import { Trash2Icon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { deleteProductAction } from "@/lib/actions/admin.actions";

export function DeleteProductButton({ id, name }: { id: string; name: string }) {
  const { t } = useT();
  return (
    <form
      action={deleteProductAction}
      onSubmit={(event) => {
        if (!window.confirm(formatMessage(t.deleteProductConfirm, { name }))) {
          event.preventDefault();
        }
      }}
    >
      <input type="hidden" name="id" value={id} />
      <Button type="submit" variant="destructive" size="sm" aria-label={formatMessage(t.deleteName, { name })}>
        <Trash2Icon />
      </Button>
    </form>
  );
}
