import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const corsHeaders = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
};

/** Deletes everything under a folder of the documents bucket. */
// deno-lint-ignore no-explicit-any
async function removeFolder(client: any, folder: string): Promise<void> {
  const bucket = client.storage.from("documents");
  // Removing shrinks the listing, so the first page is always the next batch.
  for (;;) {
    const { data, error } = await bucket.list(folder, { limit: 100 });
    if (error) throw error;
    if (!data?.length) return;
    const files: string[] = [];
    for (const item of data) {
      // A folder has no id.
      if (item.id) files.push(`${folder}/${item.name}`);
      else await removeFolder(client, `${folder}/${item.name}`);
    }
    if (files.length) {
      const { data: gone, error: removeError } = await bucket.remove(files);
      if (removeError) throw removeError;
      if (!gone?.length) throw new Error(`could not remove files in ${folder}`);
    }
  }
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") {
    return new Response(null, { headers: corsHeaders });
  }

  const authHeader = req.headers.get("Authorization");
  if (!authHeader?.startsWith("Bearer ")) {
    return new Response(JSON.stringify({ error: "Unauthorized" }), {
      status: 401,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  const token = authHeader.replace("Bearer ", "");

  // JWT already verified by verify_jwt = true in config - decode payload to get user ID
  let userId: string;
  try {
    const payload = JSON.parse(
      atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")),
    );
    userId = payload.sub;
    if (!userId) throw new Error("No sub claim");
  } catch {
    return new Response(JSON.stringify({ error: "Invalid token" }), {
      status: 401,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  const SUPABASE_URL = Deno.env.get("SUPABASE_URL");
  const SUPABASE_SERVICE_ROLE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");

  if (!SUPABASE_URL || !SUPABASE_SERVICE_ROLE_KEY) {
    return new Response(JSON.stringify({ error: "Server not configured" }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  const adminClient = createClient(SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  // Uploaded PDFs live in storage, which deleting the user does not touch, and
  // the privacy policy promises everything goes. Files first: once the user is
  // gone, nobody is left to retry.
  try {
    await removeFolder(adminClient, userId);
    await removeFolder(adminClient, `serverocr/${userId}`);
  } catch (e) {
    console.error("delete-account storage error:", e);
    return new Response(JSON.stringify({ error: "Failed to delete account" }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  const { error } = await adminClient.auth.admin.deleteUser(userId);
  if (error) {
    console.error("delete-account error:", error);
    return new Response(JSON.stringify({ error: "Failed to delete account" }), {
      status: 500,
      headers: { ...corsHeaders, "Content-Type": "application/json" },
    });
  }

  return new Response(JSON.stringify({ success: true }), {
    headers: { ...corsHeaders, "Content-Type": "application/json" },
  });
});
