# Zotero Better Vertical Tabs

[![Using Zotero Plugin Template](https://img.shields.io/badge/Using-Zotero%20Plugin%20Template-blue?style=flat-square&logo=github)](https://github.com/windingwind/zotero-plugin-template)

Una extensión de pestañas verticales para [Zotero](https://www.zotero.org/).

[English](../README.md) | [简体中文](./README-zhCN.md) | [Español](./README-esES.md)

<img src=".\figs\logo.jpg" />

Un complemento de pestañas verticales tanto para la ventana principal de Zotero como para el lector de PDF.

Este complemento le ayuda a gestionar las pestañas abiertas mediante una barra lateral vertical, facilitando la localización de pestañas, el cambio de vista y la organización de pestañas en categorías.

---

# 🧩 Funciones

## 1️⃣ Ventana principal

Tras instalar el complemento, una barra lateral de pestañas verticales (VT) aparece en el lado izquierdo de la ventana principal. Se expande automáticamente al pasar el ratón por encima y se contrae al alejarlo.

<img src=".\figs\VT.gif" />

La VT de la ventana principal admite actualmente:

1. **Sincronización de pestañas**: Se mantiene sincronizada con la barra de pestañas nativa de Zotero; los adjuntos muestran el icono de su elemento padre.

2. **Tarjeta flotante de detalles**: Muestra información detallada del elemento al pasar el ratón sobre una pestaña.

   **Imagen de vista previa de la tarjeta flotante**:

   En un lector de Zotero, haga clic derecho en la pestaña y seleccione **"Capturar imagen de vista previa"** para entrar en el modo de captura. Seleccione un área de imagen para asociarla con el elemento principal de la pestaña y mostrarla en la tarjeta flotante.

   <img src=".\figs\CardFigs.gif" />

   - La imagen de vista previa se conserva al cerrar y volver a abrir la pestaña.
   - Capturar otra imagen de vista previa reemplaza la anterior.
   - La imagen se adapta al ancho de la tarjeta flotante y tiene una altura máxima.
   - La parte que supere la altura máxima no se muestra en la tarjeta flotante.

3. **Búsqueda de pestañas**: Filtra rápidamente las pestañas abiertas mediante el cuadro de búsqueda situado en la parte superior.

4. **Arrastrar y soltar**: Arrastre pestañas para reordenarlas o clasificarlas; también se pueden arrastrar categorías enteras. Use **Ctrl/Shift+clic** para seleccionar múltiples pestañas y arrastrarlas en lote. En el modo de múltiples ventanas de Zotero 11, también puede arrastrar pestañas, pestañas de biblioteca y categorías completas entre ventanas.

5. **Guardar e importar categorías**: Guarde las categorías que use con frecuencia localmente e impórtelas con un solo clic cuando las necesite.

   <img src=".\figs\Category.jpg" />

## 2️⃣ Creación de categorías

El complemento ofrece tres formas de crear categorías, facilitando la organización de pestañas por proyecto, tema o plan de lectura:

- **① Menú de clic derecho**: Seleccione una o más pestañas, clic derecho → "Agregar categoría".

  <img src=".\figs\add1.jpg" width="300" />

- **② Arrastrar a la zona "+ Nueva categoría"**: Arrastre pestañas al cuadro punteado en la parte superior de la barra lateral y suéltelas para crear una nueva categoría.

  <img src=".\figs\add2.gif" width="300" />

- **③ Menú Más**: Haga clic en "Más" → "Agregar categoría" en la esquina superior derecha para crear una categoría vacía, luego arrastre pestañas a ella.

  <img src=".\figs\add3.jpg" width="300" />

## 3️⃣ Modos de expansión

El menú "Más" ofrece tres modos de expansión de la barra lateral para adaptarse a diferentes flujos de trabajo:

| Modo           | Comportamiento                                                                                                                        |
| -------------- | ------------------------------------------------------------------------------------------------------------------------------------- |
| **Automático** | Se expande al pasar el ratón, se contrae al alejarlo — ideal para navegar rápidamente por las pestañas                                |
| **Manual**     | No se expande al pasar el ratón; haga clic en el botón Pin para expandir. Permanece expandido hasta que se vuelva a hacer clic en Pin |
| **Mínimo**     | Igual que Manual, pero la barra contraída se reduce a solo 20px con el icono, para una mínima distracción visual                      |

Los cambios de modo surten efecto inmediatamente en todas las ventanas.

## 4️⃣ Gestión del lector PDF

Zotero ejecuta los lectores PDF en entornos aislados. Cuantos más lectores estén abiertos, más memoria se consume. Este complemento proporciona las siguientes herramientas para gestionar los recursos del lector:

- **Indicador verde de resalte**: Las pestañas con un lector PDF abierto muestran una barra vertical verde en el extremo izquierdo — reconocible de un vistazo (puede desactivarse en Preferencias).

- **Cierre/Apertura manual del lector**: Clic derecho en una pestaña → "Cerrar lector" / "Abrir lector" para liberar memoria instantáneamente — sin afectar a la pestaña.

- **Cierre automático de lectores inactivos**: Activado por defecto. El complemento cierra automáticamente los lectores PDF que no se hayan leído durante un número determinado de minutos. El valor predeterminado es 120 minutos, ajustable en Preferencias.

## 5️⃣ Cierre automático de pestañas inactivas

Para evitar la acumulación de pestañas no leídas durante mucho tiempo, el complemento puede cerrar automáticamente las pestañas que no se hayan leído durante un número determinado de días.

- **Desactivado por defecto**: Debe habilitarse manualmente en Preferencias.
- Se puede configurar un umbral de días — las pestañas no leídas más allá de este límite se cierran automáticamente.
- Las pestañas dentro de categorías están protegidas contra el cierre automático de forma predeterminada, porque se usan con frecuencia y las categorías se pueden contraer. Esta protección se puede desactivar.

## 6️⃣ Subtítulos personalizados

Haga clic en **«Subtítulo personalizado»** en Preferencias para personalizar el subtítulo que se muestra bajo el título de cada pestaña. Aplique y reordene las etiquetas arrastrándolas: intuitivo y cómodo.

<img src=".\figs\custom-subtitle.jpg" width="700" />

El subtítulo predeterminado actual es **«Última lectura» + «Primer autor (apellido)» + «Abreviatura de la revista»**.

## 7️⃣ Sincronización entre dispositivos (Beta)

Mantenga su espacio de lectura sincronizado entre dispositivos mediante una carpeta de configuración alojada en un servicio de almacenamiento en la nube de terceros. Se sincronizan las pestañas abiertas, las categorías y su orden, las categorías guardadas y las imágenes de vista previa de las tarjetas flotantes.

**Configuración:**

1. Asegúrese de que todos los dispositivos usan la misma base de datos de la biblioteca de Zotero, para que los identificadores de los elementos coincidan. Iniciar sesión con la misma cuenta de Zotero no garantiza por sí solo que esto se cumpla.
2. En cada dispositivo, abra las preferencias del complemento → **Sincronización entre dispositivos** y active **Habilitar sincronización de pestañas entre dispositivos**. Esta función beta está desactivada de forma predeterminada.
3. Haga clic en **Ubicación de la carpeta de configuración** y seleccione una carpeta gestionada por su servicio de nube. Asegúrese de que todos los dispositivos sincronicen la misma carpeta `BetterVerticalTabsSync`. De forma predeterminada, se crea dentro de la carpeta Documentos del sistema. Al cambiar la ubicación, el complemento mueve allí la carpeta existente con todo su contenido.
4. Elija si desea sincronizar las pestañas sin categoría y las categorías guardadas. Ambas opciones están activadas de forma predeterminada.

**Cómo funciona:**

- Los cambios locales en pestañas o categorías se cargan cuando pasan **30 segundos** sin nuevos cambios. Los cambios pendientes también se cargan al cerrar Zotero normalmente.
- El complemento busca cambios al iniciar Zotero y cuando la ventana vuelve a estar activa. También usa notificaciones de cambios en archivos y comprobaciones periódicas de baja frecuencia para detectar cambios de otros dispositivos.
- Haga clic en el **icono de nube** de la parte superior de la barra lateral para **Subir sincronización** o **Descargar sincronización** manualmente y consultar la hora de la última actualización del archivo.
- Los cambios se combinan registro por registro. En la medida de lo posible se conservan los cambios en pestañas distintas; si varios dispositivos modifican el mismo registro, prevalece el cambio más reciente. Varias pestañas abiertas del mismo elemento de Zotero se consideran una sola pestaña sincronizada.

La carpeta de sincronización contiene `BVT-vertical-tabs-sync.json` y la carpeta de imágenes `Tab preview figs`. Sincronice la carpeta completa. La transferencia entre dispositivos depende del cliente y del servicio de nube que utilice.

## 8️⃣ Múltiples ventanas y pestañas de biblioteca en Zotero 11

En Zotero 11, la barra lateral vertical se divide en dos áreas: arriba la de **Pestañas de biblioteca** y abajo la de **Pestañas normales**.

- **Abrir bibliotecas como pestañas**: Arrastre una carpeta de colección al área de **Pestañas de biblioteca** o haga clic derecho en una colección y elija **«Abrir en nueva pestaña»** para abrirla como una pestaña de biblioteca.
- **Gestionar pestañas de biblioteca**: Reordene las pestañas de biblioteca en la barra lateral o muévalas entre ventanas.
- **Añadir a una nueva ventana**: Los menús contextuales de pestañas, pestañas de biblioteca y categorías incluyen **«Añadir a una nueva ventana»** para abrirlas en una nueva ventana.
- **Arrastrar entre ventanas**: Arrastre pestañas, pestañas de biblioteca y categorías completas entre ventanas de Zotero, con una experiencia de arrastre más fluida e intuitiva en la barra lateral.
- **Restaurar ventanas cerradas con ×**: Zotero no restaura en el siguiente inicio las ventanas cerradas con el botón ×. Active **«Restaurar ventanas cerradas manualmente al reiniciar Zotero»** en Preferencias (activado de forma predeterminada) para que esas ventanas y sus pestañas se restauren al volver a iniciar Zotero.
- **Disolver ventana definitivamente**: Para cerrar una ventana y que no se restaure nunca, use **«Más → Disolver ventana»**. Para mostrar una confirmación antes, active **«Mostrar confirmación antes de disolver una ventana»** en Preferencias. **«Disolver todas las ventanas guardadas»** cierra definitivamente todas las ventanas guardadas excepto la última que realizó una acción.

## 9️⃣ Preferencias

El complemento ofrece las siguientes preferencias (`Editar` → `Preferencias` → `Better Vertical Tabs`):

- **Altura de pestaña personalizada**: Ajuste la altura de visualización de cada elemento de pestaña en la VT.
- **Modo de expansión**: Cambie entre los modos Automático / Manual / Mínimo.
- **Habilitar efecto de desenfoque**: Use un fondo de cristal esmerilado para ventanas emergentes y tarjetas flotantes; desactívelo si su entorno no admite `backdrop-filter` o según su preferencia personal.
- **Habilitar expansión automática integrada**: Al activarla, al pasar el ratón por la parte superior de la barra lateral esta se expande de forma integrada en lugar de flotar sobre el contenido.
- **Habilitar animación de expansión/contracción de la barra lateral**: Aplica animaciones al expandir o contraer la barra lateral. Desactívela si la animación resulta entrecortada; no afecta a la animación de expansión automática del modo flotante.
- **Indicador de resalte del lector PDF**: Muestra una barra indicadora verde en las pestañas con un lector PDF abierto; puede desactivarse.
- **Cierre automático de lectores inactivos**: Cuando está activado, los lectores PDF inactivos durante más de X minutos se cierran automáticamente.
- **Cierre automático de pestañas inactivas**: Cuando está activado, las pestañas inactivas durante más de X días se cierran automáticamente; desactivado por defecto.
- **Ocultar barra de pestañas nativa**: Oculta la barra de pestañas horizontal nativa de Zotero; está activada por defecto. Puedes volver a mostrarla en las preferencias.
- **Restaurar ventanas cerradas manualmente al reiniciar Zotero**: Activado de forma predeterminada. Restaura al siguiente inicio las ventanas cerradas con ×.
- **Mostrar confirmación antes de disolver una ventana**: Muestra un aviso de confirmación antes de cerrar definitivamente la ventana actual con «Más → Disolver ventana».
- **Disolver todas las ventanas guardadas**: Cierra definitivamente todas las ventanas guardadas excepto la última que realizó una acción.

---

# 🚀 Instalación

1. Descargue el archivo `.xpi` del complemento desde la página de Release.
2. Abra Zotero y haga clic en `Herramientas` → `Complementos` en la barra de menú superior.
3. Haga clic en el icono del engranaje de la esquina superior derecha → `Instalar complemento desde archivo`.
4. Seleccione el archivo `.xpi` descargado e instálelo.
5. Reinicie Zotero para que el complemento surta efecto.

---

# ⚠️ Problemas conocidos

1. Actualmente, la VT solo sincroniza el orden de las pestañas desde la barra de pestañas nativa de Zotero en una dirección: arrastrar pestañas en la barra nativa no sincronizará su orden con la VT, lo que puede provocar inconsistencias. Se recomienda gestionar el orden de las pestañas mediante la VT, o activar **Ocultar barra de pestañas nativa** en las preferencias para mostrar solo la barra de pestañas vertical.

---

# 📄 Licencia

Este proyecto es de código abierto bajo la licencia [AGPL-3.0-or-later](../LICENSE).
