Deno.serve(() => new Response(JSON.stringify({ok:true, probe:1}), {
  headers: { 'content-type': 'application/json' }
}));