export const environment = {
  production: true,
  // Antes este fichero no incluía la configuración de Supabase, de modo que
  // una compilación de producción arrancaba sin base de datos. La clave anon
  // es pública por diseño: la protección de los datos la dan las políticas
  // RLS de Supabase, no el secreto de esta clave.
  supabaseUrl: 'https://rnnotvuamabgfmfqaqnp.supabase.co',
  supabaseKey: 'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJpc3MiOiJzdXBhYmFzZSIsInJlZiI6InJubm90dnVhbWFiZ2ZtZnFhcW5wIiwicm9sZSI6ImFub24iLCJpYXQiOjE3ODczNDg1NDYsImV4cCI6MjEwMjkyNDU0Nn0.VEHcAEiEG36S6C2g5QpFOm9uiYG4TZRcW77bHrvwJnw',

  // Dirección pública del microservicio de IA (AWS Lambda; ver
  // npl_ai/docs/DESPLIEGUE_AWS.md). Debe ser HTTPS: las aplicaciones móviles
  // bloquean por defecto las llamadas HTTP en claro. El servicio se enciende
  // por periodos limitados con deploy/aws/lambda.sh; la URL se mantiene entre
  // encendidos, así que no hace falta recompilar la app para reactivarlo.
  aiServiceUrl: 'https://lctkvut6oos6fokj7zailjch7i0mfehv.lambda-url.us-east-1.on.aws',
};
