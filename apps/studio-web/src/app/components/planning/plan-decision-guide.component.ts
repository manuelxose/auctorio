import { TPipe } from '../../services/studio-i18n.service';
import { CommonModule } from '@angular/common';
import { Component, Input } from '@angular/core';
import type { KeywordRejectReason, PlanItemSelectionView } from '../../models/planning.models';
import { REJECTED } from './month-plan.component';

/** Read-only guide: how Auctorio builds an editorial plan, plus what this plan's stored research actually used. */
@Component({
  selector: 'app-plan-decision-guide',
  standalone: true,
  imports: [TPipe, CommonModule],
  styles: [`
    :host { display: grid; gap: 12px; font-size: 13px; }
    h3 { margin: 0 0 4px; font-size: 14px; }
    p, ol, ul { margin: 0; }
    ol, ul { padding-left: 18px; display: grid; gap: 6px; }
    details { border: 1px solid var(--au-border); border-radius: 10px; padding: 8px 12px; }
    summary { cursor: pointer; font-weight: 500; }
    details > :not(summary) { margin-top: 8px; }
    .pg-muted { color: var(--au-muted); overflow-wrap: anywhere; }
  `],
  template: `
    @if (view?.research; as run) {
      <section [attr.aria-label]="'Datos de este plan' | t">
        <h3>{{ 'Qué usó este plan' | t }}</h3>
        <ul>
          <li>Estrategia: {{ run.strategy.mode }}{{ run.strategy.approvedVersion ? ' · estrategia aprobada v' + run.strategy.approvedVersion : ' · sin estrategia aprobada' }}{{ run.strategy.siteIntelligenceVersion ? ' · análisis del sitio v' + run.strategy.siteIntelligenceVersion : '' }}.</li>
          @if (run.strategy.pillars.length) { <li>Pilares del sitio: {{ run.strategy.pillars.join(', ') }}.</li> }
          @if (run.strategy.priorityTopics.length) { <li>Temas prioritarios (+10 al ordenar): {{ run.strategy.priorityTopics.join(', ') }}.</li> }
          @if (run.strategy.excludedTopics.length) { <li>Temas excluidos (se descartan siempre): {{ run.strategy.excludedTopics.join(', ') }}.</li> }
          @if (run.provider) {
            <li>Datos de búsqueda de {{ run.provider }}{{ run.market ? ' para el mercado ' + run.market : '' }}: {{ run.rows | number }} palabras analizadas.</li>
            @if (run.seeds.length) { <li>Semillas: {{ seedList(run.seeds) }}.</li> }
            @if (run.competitors.length) { <li>Competidores consultados: {{ run.competitors.join(', ') }}.</li> }
            <li>Tu sitio ya posiciona {{ run.ownRankingKeywords | number }} palabras; de ahí sale la dificultad alcanzable: {{ run.reachableDifficulty }}.</li>
          } @else {
            <li>Sin datos de búsqueda medidos ({{ run.skipped || 'sin proveedor' }}): la IA propuso las palabras a partir de los temas del sitio.</li>
          }
          <li>{{ run.candidates.length }} palabras superaron los filtros y se ordenaron por puntuación.</li>
          @if (rejectedRows(run.rejected).length) { <li>Descartadas: {{ rejectedRows(run.rejected).join(', ') }}.</li> }
        </ul>
        @if (run.rejectedSample.length) {
          <p class="pg-muted">Ejemplos descartados: {{ sample(run.rejectedSample) }}</p>
        }
      </section>
    } @else if (view) {
      <p class="pg-muted">{{ 'Este plan no guardó investigación de palabras: los temas los eligió la IA a partir del análisis del sitio o los indicaste tú.' | t }}</p>
    }

    <h3>{{ 'Cómo decide Auctorio un plan editorial' | t }}</h3>
    <details>
      <summary>{{ '1. Conocer tu sitio' | t }}</summary>
      <p>{{ 'Sin análisis del sitio no hay plan. Auctorio lee tu web y guarda un perfil: temas principales, grupos de temas, público, mercado, páginas indexadas y, si la aprobaste, tu estrategia (pilares, temas prioritarios y excluidos). Cada plan anota qué versión usó.' | t }}</p>
    </details>
    <details>
      <summary>{{ '2. Calcular los huecos del calendario' | t }}</summary>
      <ul>
        <li>{{ 'Tu configuración marca artículos por día (1 a 8, por defecto 1), días de la semana, horas y canales.' | t }}</li>
        <li>{{ 'Sin horas fijadas se usan 09:00, 13:00, 18:00, 11:00, 16:00, 20:00… en ese orden.' | t }}</li>
        <li>{{ 'Se saltan fechas excluidas, ventanas sin publicación y huecos a menos de 30 minutos.' | t }}</li>
        <li>{{ 'En automático el horizonte es de 30 días y se rellena un mes cada vez, solo en huecos vacíos.' | t }}</li>
        <li>{{ 'La IA nunca elige la fecha: cada artículo ocupa el siguiente hueco libre en orden.' | t }}</li>
      </ul>
    </details>
    <details>
      <summary>{{ '2b. Reservar huecos para reescrituras de fuentes' | t }}</summary>
      <ul>
        <li>{{ 'Si tu configuración indica un % de reescrituras, ese porcentaje de huecos (nunca todos) se llena con noticias recientes de tus fuentes y de las fuentes globales: estrenos, lanzamientos, actualidad.' | t }}</li>
        <li>{{ 'Solo cuentan noticias de menos de 72 horas, con puntuación de la fuente por encima del mínimo de tu política de reescritura, dentro de las categorías permitidas y que tu sitio no haya cubierto ya.' | t }}</li>
        <li>{{ 'Ocupan los huecos más próximos, porque las noticias caducan. Si no hay suficientes, esos huecos vuelven a planificarse por palabra clave.' | t }}</li>
        <li>{{ 'Antes de redactar, Crawl4AI lee el artículo original completo (si no, se lee la página directamente) y su texto entra como evidencia del artículo.' | t }}</li>
      </ul>
    </details>
    <details>
      <summary>{{ '3. Detectar oportunidades en Search Console' | t }}</summary>
      <ul>
        <li>{{ 'Búsquedas en posiciones 4–20 con 100+ impresiones durante 10+ días (cerca de la primera página).' | t }}</li>
        <li>{{ 'Búsquedas nuevas (desde 30 impresiones) o con 100+ impresiones que ninguna página cubre.' | t }}</li>
        <li>{{ 'CTR por debajo del 60 % de lo esperado (200+ impresiones), caídas de 50+ clics, canibalización, grupos de temas débiles (300+ impresiones) y picos de temporada (×2).' | t }}</li>
        <li>{{ 'Cada oportunidad recibe puntuación (0–100) y confianza: 45 % cobertura de datos + 55 % calidad de la evidencia; baja si los datos no son tuyos o tienen más de 10–30 días. Prioridad = puntuación × confianza.' | t }}</li>
        <li>Se descartan o aplazan: fuera de tema, relevancia &lt; 30, ya planificadas, duplicadas, riesgo de canibalización, evidencia insuficiente (confianza &lt; 35) y páginas tocadas hace menos de 28 días.</li>
      </ul>
    </details>
    <details>
      <summary>{{ '4. Investigar si faltan temas' | t }}</summary>
      <ul>
        <li>{{ 'Se busca reserva para unos 75 días de publicaciones (mínimo 15 oportunidades).' | t }}</li>
        <li>{{ 'Cuentan las de puntuación ≥ 40, confianza ≥ 35, acción "crear" o "reforzar grupo" y evidencia externa de menos de 120 días. Con puntuación ≥ 70 o aprobadas son prioritarias.' | t }}</li>
        <li>{{ 'Si no basta y el modo es automático, se lanza una investigación (máximo 0,25 $ y no antes de 14 días desde la anterior).' | t }}</li>
      </ul>
    </details>
    <details>
      <summary>{{ '5. Reunir palabras candidatas' | t }}</summary>
      <ol>
        <li>{{ 'Oportunidades abiertas o aprobadas de Search Console e investigación (aprobadas primero).' | t }}</li>
        <li>{{ 'Palabras medidas desde semillas: huecos frente a competidores, temas principales y grupos del sitio (hasta 5).' | t }}</li>
        <li>{{ 'Lo que posicionan tus 3 competidores con más solapamiento.' | t }}</li>
        <li>{{ 'Lo que ya posiciona tu propio dominio.' | t }}</li>
      </ol>
      <p class="pg-muted">{{ 'Solo se reutilizan datos ya comprados: reunir candidatas no gasta.' | t }}</p>
    </details>
    <details>
      <summary>{{ '6. Filtrar' | t }}</summary>
      <p>Se quitan las palabras sin búsquedas ni datos propios, las que tu sitio ya posiciona, las fuera de tema o con relevancia &lt; 30, las que compiten con otro contenido tuyo, los temas excluidos y las variantes (se agrupan bajo la palabra principal).</p>
    </details>
    <details>
      <summary>{{ '7. Puntuar' | t }}</summary>
      <ul>
        <li><strong>{{ 'Demanda' | t }}</strong>{{ ': búsquedas al mes en escala logarítmica (o tus impresiones si no hay volumen).' | t }}</li>
        <li><strong>{{ 'Alcanzable' | t }}</strong>{{ ': tu posición media o la dificultad frente a la que tu sitio puede ganar (percentil 75 de tus palabras, entre 20 y 60; 30 si se sabe poco).' | t }}</li>
        <li><strong>{{ 'Relevancia' | t }}</strong>{{ ': encaje con los temas del sitio.' | t }}</li>
        <li><strong>{{ 'Intención' | t }}</strong>{{ ': valor del tipo de búsqueda para tu tipo de sitio.' | t }}</li>
      </ul>
      <p>{{ 'Se combinan con una media geométrica ponderada. Los pesos dependen del tipo de sitio (medio, empresa, negocio local, servicios, tienda, web nueva) y puedes ajustarlos. Si se conoce menos del 35 % del peso, no hay puntuación.' | t }}</p>
    </details>
    <details>
      <summary>{{ '8. Ordenar y reservar' | t }}</summary>
      <p>{{ 'Primero las aprobadas; después por puntuación, +10 si es tema prioritario y −8 por cada vez que ese tema ya salió, para no repetir. Las elegidas se reservan 1 hora para que dos planes no cojan la misma, y cada oportunidad da un solo artículo.' | t }}</p>
    </details>
    <details>
      <summary>{{ '9. Escribir los briefs' | t }}</summary>
      <ul>
        <li>{{ 'La IA recibe las palabras medidas y debe usarlas literalmente; si cambia la palabra, el brief se descarta.' | t }}</li>
        <li>{{ 'Cada brief se valida: títulos y palabras repetidas, enlaces internos que existan, evidencias de la lista, relevancia, canibalización y longitud.' | t }}</li>
        <li>{{ 'Si quedan huecos se reintenta; si aun así faltan, el plan queda "parcial" con el motivo.' | t }}</li>
      </ul>
    </details>
    <details>
      <summary>{{ '10. Respetar el presupuesto' | t }}</summary>
      <p>{{ 'Antes de generar se comprueba el presupuesto de IA, y cada consulta SEO de pago reserva su precio máximo antes de enviarse. Sin presupuesto, el plan no se genera.' | t }}</p>
    </details>
  `,
})
export class PlanDecisionGuideComponent {
  @Input() view: PlanItemSelectionView | null = null;

  seedList(seeds: Array<{ keyword: string }>): string { return seeds.map((s) => s.keyword).join(', '); }
  sample(rows: Array<{ keyword: string; reason: KeywordRejectReason }>): string {
    return rows.slice(0, 6).map((r) => `"${r.keyword}" (${REJECTED[r.reason] ?? r.reason})`).join(', ');
  }
  rejectedRows(rejected: Partial<Record<KeywordRejectReason, number>>): string[] {
    return (Object.entries(rejected) as Array<[KeywordRejectReason, number]>).filter(([, n]) => n > 0).map(([r, n]) => `${n} ${REJECTED[r] ?? r}`);
  }
}
