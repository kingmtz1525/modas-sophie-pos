/** Aviso de Privacidad — página pública, sin inicio de sesión.
 *  Google exige esta URL para publicar la pantalla de consentimiento de
 *  OAuth: https://modas-sophie-pos.pages.dev/privacidad
 *  No usa autenticación ni datos del negocio: es solo texto informativo. */

export default function Privacy() {
  return (
    <main className="privacy">
      <div className="privacy-card">
        <p className="privacy-brand">Modas Sophie · Sophie Phone · Sophie Accesorios</p>
        <h1>Aviso de Privacidad</h1>
        <p className="muted">Última actualización: 5 de diciembre de 2026.</p>

        <h2>Quiénes somos</h2>
        <p>Esta aplicación es el punto de venta de Modas Sophie, Sophie Phone y Sophie Accesorios, operada por su dueño, para llevar las ventas, el inventario y los créditos del negocio.</p>

        <h2>Qué datos guardamos</h2>
        <p>Para identificar a quien usa la aplicación guardamos el nombre y el correo de su cuenta. Para operar el punto de venta guardamos los datos propios del negocio: ventas, inventario, clientes y abonos.</p>

        <h2>Inicio de sesión con Google</h2>
        <p>Al entrar con Google, la aplicación recibe solo el nombre, el correo y la foto de perfil de tu cuenta de Google. No recibe tu contraseña ni el contenido de tu correo.</p>

        <h2>Con quién se comparten</h2>
        <p>Tus datos no se venden ni se comparten con terceros, salvo con el proveedor que guarda los datos y maneja el inicio de sesión, solo lo necesario para que el servicio funcione.</p>

        <h2>Tus derechos</h2>
        <p>Puedes pedir la corrección o la eliminación de tus datos personales al dueño del negocio.</p>

        <h2>Contacto</h2>
        <p>Para cualquier duda sobre este aviso, escribe a <a href="mailto:cesar.1525.mtz@gmail.com">cesar.1525.mtz@gmail.com</a>.</p>

        <a className="btn btn-ghost" href="/">Volver al inicio de sesión</a>
      </div>
    </main>
  )
}
