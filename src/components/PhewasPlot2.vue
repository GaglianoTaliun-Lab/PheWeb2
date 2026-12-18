<script setup>
import LocusZoom from 'locuszoom';
import { parseFields } from 'locuszoom/esm/helpers/display';
import 'locuszoom/dist/locuszoom.css';
import * as d3 from 'd3'
import _ from 'underscore'
import { onMounted, onUnmounted, ref, watch, nextTick } from 'vue';
import { useRoute } from 'vue-router';
import axios from 'axios';
import * as utils from '@/pages/variant/Variant.js'
import IsLoading from '@/components/IsLoading.vue';
import IsFailing from '@/components/IsFailing.vue';
import { getItemSampleSize } from '../utils/formatters.js';
import { stratificationToQuery } from '@/utils/stratifications.js';
import { onLabelChange, emitLabelChange } from '@/utils/phewasLabelSync.js';

const api = import.meta.env.VITE_APP_CLSA_PHEWEB_API_URL;

const props = defineProps({
    key : {
        type : String
    },
    stratification: {
        type: String
    },
    categoryList : {
        type: Array,
        required : false,
    }
});

const isLoading = ref(true);

const plot = ref(null)
const data = ref(null)
const xAxisTicks = ref([])

// ---------- Labels ----------

// one entry per panel, keyed by stratification (e.g. ".european.male"), each holding two dictionaries keyed by
// pheno/category pair (see labelKey):
//   default: the 10 most significant phenos of the panel, in their first category only
//   displayed: the pairs whose label is displayed (initialized from default, toggled with ctrl + left click)
let labels = {};

// unregisters this plot from the label changes of the other plots (see phewasLabelSync.js)
let stopLabelSync = () => {};

// key of a pheno/category pair in the labels dictionaries
const labelKey = (pheno) => `${pheno.phenocode}|${pheno.category}`;
const categoryTooltip = ref({ visible: false, html: '', left: 0, top: 0, arrowLeft: 8 })
const categoryTooltipEl = ref(null)
const categoryTooltipLayout = custom_LocusZoom_Layouts_get('data_layer', 'phewas_pvalues', {
    "tooltip.closable": false,
    "tooltip.html": ("<div><strong style='color:{{color}}'>{{category_name}}</strong></div>\n" +
                    "<div>{{n_phenos}} phenotypes</div>"),
}).tooltip
const route = useRoute();
const variantCode = route.params.variant_id;

const fetchData = async () => {

    var result = [];
    try {
      const variantPath = props.stratification ? `${variantCode}/${props.stratification}` : variantCode;
      const response = await axios.get(`${api}/variant/${variantPath}`);
      result.push(response.data);
      result[0].stratification = '.' + props.stratification;
    } catch (error) {
      console.log(
        `Error fetching plotting data with stratification ${props.stratification}:`,
        error
      );
    }

    data.value = result

}

function custom_LocusZoom_Layouts_get(layout_type, layout_name, customizations) {
    // Similar to `LocusZoom.Layouts.get` but also accepts keys like "axes.x.ticks"
    var layout = LocusZoom.Layouts.get(layout_type, layout_name);
    Object.keys(customizations).forEach(function(key) {
        var value = customizations[key];
        if (!key.includes(".")) {
            layout[key] = value;
        } else {
            var key_parts = key.split(".");
            var obj = layout;
            for (var i=0; i < key_parts.length-1; i++) {
                obj = obj[key_parts[i]];
            }
            obj[key_parts[key_parts.length-1]] = value;
        }
    });
    return layout;
}

// ---------- Download ----------
const LABELLED_PANEL_MARGIN_BOTTOM = 150;
const DOWNLOAD_MARGIN_BOTTOM = 400;
const DOWNLOAD_EXTRA_MARGIN_RIGHT = 200;

// lay out panels flagged with `download_margin` with these margins while `generate` runs, then restore them
function withDownloadLayout(plot, generate) {
    const panels = Object.values(plot.panels).filter(panel => panel.layout.download_margin);
    const saved = panels.map(panel => ({ height: panel.layout.height, margin: { ...panel.layout.margin } }));

    panels.forEach(panel => {
        const { bottom, extra_right } = panel.layout.download_margin;
        panel.layout.height += bottom - panel.layout.margin.bottom;
        panel.layout.margin.bottom = bottom;
        panel.layout.margin.right += extra_right;
    });
    plot.positionPanels();

    try {
        return generate();
    } finally {
        panels.forEach((panel, i) => {
            panel.layout.height = saved[i].height;
            Object.assign(panel.layout.margin, saved[i].margin);
        });
        plot.positionPanels();
    }
}


{
    class MultiCategoryLinks extends LocusZoom.DataLayers.get('orthogonal_line') {
        render() {
            const panel = this.parent;
            const neglog10 = LocusZoom.TransformationFunctions.get('neglog10_handle0');
            const scatter = Object.values(panel.data_layers).find(layer => layer.layout.type === 'scatter');

            const points_by_phenocode = {};
            ((scatter && scatter.data) || [])
                .filter(d => neglog10(d.pval) > this.layout.offset)
                .forEach(d => {
                    (points_by_phenocode[d.phenocode] = points_by_phenocode[d.phenocode] || []).push(d);
                });

            this.data = Object.values(points_by_phenocode)
                .filter(points => points.length > 1)
                .map(points => _.sortBy(points, 'x'));

            // one segment between each pair of consecutive points, starting 5px after the first point and ending 5px before the second
            const gap = 5;
            const y_scale = panel[`y${this.layout.y_axis.axis}_scale`];
            const line = points => {
                const coords = points.map(d => [panel.x_scale(d.x), y_scale(neglog10(d.pval))]);
                let path = '';
                for (let k = 1; k < coords.length; k++) {
                    const [x1, y1] = coords[k - 1];
                    const [x2, y2] = coords[k];
                    const length = Math.hypot(x2 - x1, y2 - y1);
                    if (length <= 2 * gap) continue;
                    const ux = (x2 - x1) / length;
                    const uy = (y2 - y1) / length;
                    path += `M${x1 + gap * ux},${y1 + gap * uy}L${x2 - gap * ux},${y2 - gap * uy}`;
                }
                return path;
            };

            const selection = this.svg.group
                .selectAll('path.lz-data_layer-line')
                .data(this.data);

            selection.enter()
                .append('path')
                .attr('class', 'lz-data_layer-line')
                .merge(selection)
                .attr('d', line)
                .attr('fill', 'none')
                .attr('stroke', 'black')
                .attr('stroke-width', '2px')
                .attr('stroke-dasharray', '1px 2px')
                .style('pointer-events', 'none');

            selection.exit().remove();
        }
    }
    LocusZoom.DataLayers._items.delete('multi_category_links');
    LocusZoom.DataLayers.add('multi_category_links', MultiCategoryLinks);
}

// ---------- Labels without sliding animation ----------

// same as LocusZoom's scatter `separate_labels`, but every iteration is done at once instead of one per setTimeout,
// so the labels are drawn directly at their final position instead of sliding there
function separateLabelsWithoutAnimation() {
    if (!this.layout.label) {
        return;
    }
    const data_layer = this;
    const alpha = 0.5;
    const spacing = this.layout.label.spacing;
    const min_y = 2 * spacing;
    const max_y = data_layer.parent.layout.height - data_layer.parent.layout.margin.top - data_layer.parent.layout.margin.bottom - (2 * spacing);

    // after ~150 iterations we're probably beyond diminishing returns
    for (let iteration = 0; iteration < 150; iteration++) {
        let again = false;

        data_layer.label_texts.each(function () {
            const a = this;
            const da = d3.select(a);
            const y1 = da.attr('y');
            data_layer.label_texts.each(function () {
                const b = this;
                if (a === b) {
                    return;
                }
                const db = d3.select(b);
                // labels on opposite sides of the chart don't collide
                if (da.attr('text-anchor') !== db.attr('text-anchor')) {
                    return;
                }
                const abound = da.node().getBoundingClientRect();
                const bbound = db.node().getBoundingClientRect();
                const collision = abound.left < bbound.left + bbound.width + (2 * spacing) &&
                    abound.left + abound.width + (2 * spacing) > bbound.left &&
                    abound.top < bbound.top + bbound.height + (2 * spacing) &&
                    abound.height + abound.top + (2 * spacing) > bbound.top;
                if (!collision) {
                    return;
                }
                again = true;

                // push the two colliding labels up and down a little bit, keeping them inside the data layer
                const y2 = db.attr('y');
                const sign = abound.top < bbound.top ? 1 : -1;
                const adjust = sign * alpha;
                let new_a_y = +y1 - adjust;
                let new_b_y = +y2 + adjust;
                let delta;
                if (new_a_y - (abound.height / 2) < min_y) {
                    delta = +y1 - new_a_y;
                    new_a_y = +y1;
                    new_b_y += delta;
                } else if (new_b_y - (bbound.height / 2) < min_y) {
                    delta = +y2 - new_b_y;
                    new_b_y = +y2;
                    new_a_y += delta;
                }
                if (new_a_y + (abound.height / 2) > max_y) {
                    delta = new_a_y - +y1;
                    new_a_y = +y1;
                    new_b_y -= delta;
                } else if (new_b_y + (bbound.height / 2) > max_y) {
                    delta = new_b_y - +y2;
                    new_b_y = +y2;
                    new_a_y -= delta;
                }
                da.attr('y', new_a_y);
                db.attr('y', new_b_y);
            });
        });

        if (!again) {
            break;
        }
    }

    // lines follow the labels
    if (data_layer.layout.label.lines) {
        const label_elements = data_layer.label_texts.nodes();
        data_layer.label_lines.attr('y2', (d, i) => d3.select(label_elements[i]).attr('y'));
    }
}

// SVG download button that exports the plot with the download layout
if (!LocusZoom.Widgets._items.has('download_expanded')) {
    class DownloadExpanded extends LocusZoom.Widgets.get('download') {
        _generateSVG() {
            return withDownloadLayout(this.parent_plot, () => super._generateSVG());
        }
    }
    LocusZoom.Widgets._items.set('download_expanded', DownloadExpanded);
}

function reorderListByValues(dictList, orderedValues, key ) {
    const dictMap = dictList.reduce((map, obj) => {
        map[obj[key]] = obj;
        return map;
    }, {});

    return orderedValues.map(value => dictMap[value]);
}

function generatePlot(variant_list){

    variant_list = JSON.parse(JSON.stringify(variant_list))

    var order = []

    variant_list.forEach((variant) => {
        order.push(variant.stratification)
    });

    variant_list = reorderListByValues(variant_list, order, 'stratification') 

    var best_neglog10_pval = 0;

    variant_list.forEach(variant => {
        var value = d3.max(variant.phenos.map(function(x) { return LocusZoom.TransformationFunctions.get('neglog10')(x.pval); }));
        if (value > best_neglog10_pval){
            best_neglog10_pval = value
        }
    })

    var neglog10_handle0 = function(x) {
        if (x === 0) return best_neglog10_pval * 1.1;
        return -Math.log(x) / Math.LN10;
    };

    if (!LocusZoom.TransformationFunctions._items.has("neglog10_handle0")){
        LocusZoom.TransformationFunctions.add("neglog10_handle0", neglog10_handle0);

    }


    var global_panels = [];

    // Define data sources object
    // TODO: Can this be replaced with StaticSource + deepcopy?
    if(LocusZoom.Adapters._items.has('PheWebSource')){
        LocusZoom.Adapters._items.delete('PheWebSource');
    }

    var neglog10_significance_threshold_list = []

    variant_list.forEach(variant => {
        neglog10_significance_threshold_list.push(-Math.log10(0.05 / variant.phenos.length))
    })

    // one entry per pheno/category pair, so that category is a single string from here on
    variant_list.forEach(variant => {
        variant.phenos = variant.phenos.flatMap(pheno =>
            [].concat(pheno.category ?? []).map(categ => ({ ...pheno, category: categ }))
        );
    })

    var panel_list = []

    variant_list.forEach(variant => {
        // sort phenotypes
        if (_.any(variant.phenos.map(function(d) { return d.phenocode; }).map(parseFloat).map(isNaN))) {
            variant.phenos = _.sortBy(variant.phenos, function(d) { return d.phenocode; });
        } else {
            variant.phenos = _.sortBy(variant.phenos, function(d) { return parseFloat(d.phenocode); });
        }
    })

    // Build global list of unique categories from all variants or props
    let global_unique_categories = [];

    if (!props.categoryList) {
        const all_categories = new Set();
        variant_list.forEach(variant => {
            variant.phenos.forEach(pheno => {
                all_categories.add(pheno.category);
            });
        });
        global_unique_categories = Array.from(all_categories);
    } else {
        global_unique_categories = [...props.categoryList];
    }

    // Use the same global category list for each variant
    const unique_categories_list = variant_list.map(() =>
        JSON.parse(JSON.stringify(global_unique_categories))
    );

    const gap = 5;

    // categories present in the data, in the order of global_unique_categories
    const present_categories = new Set(variant_list.flatMap(v => v.phenos.map(p => p.category)));
    var categories_position_map = global_unique_categories.filter(categ => present_categories.has(categ));
    
    const global_category_offset = Object.fromEntries(
        categories_position_map.map((c, i) => [c, i * gap])
    );

    LocusZoom.Adapters.extend('PheWASLZ', 'PheWebSource', {
        getData: function(state, fields, outnames, trans) {

            var list = Object.keys(state);

            var panels = list.slice(0, list.indexOf("variant"))

            if (global_panels.length == 0){
              global_panels = global_panels.concat(panels)
            } 
            var panel = global_panels.shift();


            // Override all parsing, namespacing, and field extraction mechanisms, and load data embedded within the page
            trans = trans || [];

            var panel_int = +panel;

            var data = JSON.parse(JSON.stringify(variant_list[panel_int].phenos)); //otherwise LZ adds attributes I don't want to the original data.

            data.forEach(function(d, i) {
                data[i].x = global_category_offset[data[i].category] + i;
                data[i].id = i.toString();
                data[i].show_label = !!labels[variant_list[panel_int].stratification].displayed[labelKey(data[i])];
                trans.forEach(function(transformation, t){
                    if (typeof transformation === "function"){
                        data[i][outnames[t]] = transformation(data[i][fields[t]]);
                    }
                });
            });
            return function(chain) {
                return {header: chain.header || {}, body: data};
            }.bind(this);

        }
    });

    // Build global, stable category-to-color mapping
    const category_palette = d3.schemeCategory10.concat(d3.schemeCategory10); // 10 fixed colors
    const color_by_category_all = d3.scaleOrdinal()
        .domain(global_unique_categories)
        .range(category_palette.slice(0, global_unique_categories.length));

    // rank of each category in global_unique_categories
    const category_rank = Object.fromEntries(global_unique_categories.map((c, i) => [c, i]));

    // _.sortBy is a stable sort, so phenos stay sorted by phenocode within each category

    variant_list.forEach(variant => {
        variant.phenos = _.sortBy(variant.phenos, d => category_rank[d.category] ?? Infinity);
    })

    const first_of_each_category_list = variant_list.map((variant, j) => {
    const seen = {};
    const allowed_categories = new Set(unique_categories_list[j]);
    return variant.phenos.filter(pheno => {
        if (!allowed_categories.has(pheno.category)) return false;
        if (seen[pheno.category]) return false;
        seen[pheno.category] = true;
        return true;
    });
    });

    // const category20 = d3.schemeCategory10.concat(d3.schemeCategory10);  /* d3 removed category20, so I make this terrible version */

    // var largest_number_of_categories = unique_categories_list.reduce((a, b) => (b.length > a.length ? b : a));
    // var color_by_category_all = d3.scaleOrdinal((largest_number_of_categories.length > 10) ? category20 : d3.schemeCategory10).domain(largest_number_of_categories)

    variant_list.forEach((variant, j) => {
        // remove pheno/category pairs which do not belong to unique_categories_list (unchecked categories)
        variant.phenos = variant.phenos.filter(pheno => unique_categories_list[j].includes(pheno.category));

        // phenos are sorted by x, so the first time a phenocode is seen is its first category in the plot
        const seen_phenocodes = new Set();

        variant.phenos.forEach(function(d, i) {
            d.phewas_code = d.phenocode;
            d.phewas_string = (d.phenostring || d.phenocode);
            d.category_name = d.category;
            d.color = color_by_category_all(d.category);
            d.sample_size = getItemSampleSize(d);
            d.idx = i;
            d.first_category = !seen_phenocodes.has(d.phenocode);
            seen_phenocodes.add(d.phenocode);
        });

    });

    // at most 10 labels per panel: the 10 most significant phenos (in their first category),
    // only if >=75% of the significance threshold and >=25% of the best p-value (by neglog10)
    labels = {};
    variant_list.forEach((variant, j) => {
        const default_labels = Object.fromEntries(
            _.sortBy(variant.phenos.filter(d =>
                    d.first_category
                    && d.pval >= 0
                    && neglog10_handle0(d.pval) > neglog10_significance_threshold_list[j] * 3/4
                    && neglog10_handle0(d.pval) > best_neglog10_pval / 4
                ), 'pval')
                .slice(0, 10)
                .map(d => [labelKey(d), true])
        );
        labels[variant.stratification] = { default: default_labels, displayed: { ...default_labels } };
    });

    var data_sources = new LocusZoom.DataSources()
    .add("phewas", ["PheWebSource", {url: '/this/is/not/used'}])

    variant_list.forEach((variant,i) => {

        const pheno_query = stratificationToQuery(variant_list[i].stratification.split('.').slice(1).join('.'));

        panel_list.push(
            
            custom_LocusZoom_Layouts_get('panel', 'phewas', {
                title: { 
                    text: variant_list[i].stratification.split('.').slice(1).join(', ').replace(/\b\w/g, l => l.toUpperCase()),
                    x: 50
                },
                toolbar: {
                    widgets: [
                        {
                                type: 'remove_panel',          
                                title: 'Remove Panel',   
                                label: 'Remove Panel', 
                                position: "right",
                                color: 'red',
                                suppress_confirm : 'false'
                        },
                        {type: "download_expanded", position: "right"},
                        {type: "download_png", position: "right"},
                    ]
                },
                id: i.toString(),
                min_width: 640, // feels reasonable to me
                min_height : 200,
                height : 260,
                margin: { top: 40, right: 40, bottom: 20, left: 50 },
                data_layers: [
                    LocusZoom.Layouts.get('data_layer', 'significance', {
                        unnamespaced: true,
                        offset: neglog10_significance_threshold_list[i],
                    }),
                    {
                        id: 'multi_category_links',
                        type: 'multi_category_links',
                        offset: neglog10_significance_threshold_list[i],
                    },
                    custom_LocusZoom_Layouts_get('data_layer', 'phewas_pvalues', {
                        unnamespaced: true,
                        id_field: 'idx',
                        type: 'scatter',
                        color: {
                            field: "category_name",
                            scale_function: "categorical_bin",
                            parameters: {
                                categories: unique_categories_list[i],
                                values: unique_categories_list[i].map(function(cat) { return color_by_category_all(cat); }),
                            },
                        },
                        point_shape: [
                            {
                                scale_function: 'effect_direction',
                                parameters: {
                                    '+': 'triangle',
                                    '-': 'triangledown'
                                }
                            },
                            'circle'
                        ],
                        "y_axis.field": 'pval|neglog10_handle0',  // handles pval=0 a little better
                        "y_axis.upper_buffer": 0.1,

                        "y_axis.min_extent": [0, best_neglog10_pval*1.05], // always show sig line

                        "x_axis.min_extent": [-1, variant_list[i].phenos.length], // a little x-padding so that no points intersect the edge

                        "tooltip.closable": false,
                        "tooltip.html": ("<div><strong>{{phewas_string}}</strong></div>\n" +
                                          "<div><strong style='color:{{color}}'>{{category_name}}</strong></div>\n" +
                                          utils.lz_template +
                                          "Sample size: <strong>{{sample_size}}</strong><br>" +
                                          "<br>" + 
                                          "<a href=\"" + window.location.origin + "/phenotypes/{{phewas_code}}" + pheno_query + "\"" + ">Go to Pheno Page</a>"),
                        // Show labels displayed for this stratification (see labels)
                        "label.text": "{{phewas_string}}",
                        "label.filters": [
                            // only the labels displayed for this stratification (see labels)
                            {field:"show_label", operator:"=", value:true}
                        ],
                        //"behaviors.onclick": [{action:"link", href:window.location.origin+"/phenotypes/{{phewas_code}}"}],
                    }),
                ],

                "axes.y1.label": "-log\u2081\u2080(p-value)",
            }),
        )
    });

    // add x axis labels to last panel
    const last_phenos = variant_list[panel_list.length -1].phenos
    panel_list[panel_list.length -1]["axes"]["x"]["ticks"] = first_of_each_category_list[panel_list.length -1].map(function(pheno) {
                    return {
                        style: {fill: pheno.color, "font-size":"11px", "font-weight":"bold", "text-anchor":"start"},
                        transform: "translate(15, 0) rotate(50)",
                        text: pheno.category.length > 20 ? pheno.category.slice(0, 20) + "..." : pheno.category,
                        category_name: pheno.category,
                        color: pheno.color,
                        n_phenos: last_phenos.filter(p => p.category === pheno.category).length,
                        x: global_category_offset[pheno.category] + pheno.idx
                    };
                })
    xAxisTicks.value = panel_list[panel_list.length -1]["axes"]["x"]["ticks"]

    panel_list[panel_list.length -1]['margin']['bottom'] = LABELLED_PANEL_MARGIN_BOTTOM
    panel_list[panel_list.length -1]['height'] += LABELLED_PANEL_MARGIN_BOTTOM
    panel_list[panel_list.length -1]['download_margin'] = { bottom: DOWNLOAD_MARGIN_BOTTOM, extra_right: DOWNLOAD_EXTRA_MARGIN_RIGHT }

    var layout = {
        state: {
            variant: ['chrom', 'pos', 'ref', 'alt'].map(function(d) { return variant_list[0][d];}).join("-"),
        },
        responsive_resize: true,
        mouse_guide: false,
        panels: panel_list,
    };

    plot.value = LocusZoom.populate("#" + sanitizeId(props.stratification), data_sources, layout);

    // labels placed without sliding animation, only for the scatter layers of this plot
    Object.values(plot.value.panels).forEach(panel => {
        Object.values(panel.data_layers)
            .filter(layer => layer.layout.type === 'scatter')
            .forEach(layer => { layer.separate_labels = separateLabelsWithoutAnimation; });
    });

    // ---------- Toggle labels with ctrl / alt + left click ----------

    // show or hide the label of a pheno/category pair in a panel
    const setLabel = (panel, key, value) => {
        const scatter = Object.values(panel.data_layers).find(layer => layer.layout.type === 'scatter');
        const panel_labels = labels[variant_list[+panel.id].stratification];
        if (!scatter || !panel_labels) return;

        panel_labels.displayed[key] = value;

        // a panel still loading gets the label from labels when its data arrives
        if (!scatter.initialized) return;

        // update the points already loaded, then redraw the points and their labels
        (scatter.data || []).forEach(point => {
            if (labelKey(point) === key) point.show_label = value;
        });
        scatter.render();
    };

    // ctrl + left click on a point or on its label toggles the label of its pheno/category pair in this plot,
    // alt + left click does the same and applies the new state to the other plots (other stratifications)
    // (element_clicked is emitted by LocusZoom for any click in a scatter layer, points and labels included, even after a re-render)
    plot.value.on('element_clicked', (event) => {
        if (!d3.event || !(d3.event.ctrlKey || d3.event.altKey)) return;

        const panel = event.target;
        const d = event.data;
        const panel_labels = labels[variant_list[+panel.id].stratification];
        if (!panel_labels || !d || d.phenocode === undefined) return;

        const key = labelKey(d);
        const value = !panel_labels.displayed[key];
        setLabel(panel, key, value);

        if (d3.event.altKey) {
            emitLabelChange(props.stratification, key, value);
        }
    });

    // label changes made with alt + left click in the other plots
    stopLabelSync();
    stopLabelSync = onLabelChange(({ source, key, displayed }) => {
        if (source === props.stratification || !plot.value) return;
        Object.values(plot.value.panels).forEach(panel => setLabel(panel, key, displayed));
    });

    return;
}

onUnmounted(() => {
    stopLabelSync();
});

onMounted(async () => {

    try {
        if (!LocusZoom.TransformationFunctions._items.has("percent")){
            LocusZoom.TransformationFunctions.add("percent", function(x) {
                if (x === 1) { return "100%"; }
                x = (x * 100).toPrecision(2);
                if (x.indexOf('.') !== -1) { x = x.replace(/0+$/, ''); }
                if (x.endsWith('.')) { x = x.substr(0, x.length-1); }
                return x + '%';
            });
        }

        if (!LocusZoom.ScaleFunctions._items.has("effect_direction")){
            LocusZoom.ScaleFunctions.add("effect_direction", function(parameters, input){
            if (typeof input === "undefined"){
                return null;
            } else if (!isNaN(input.beta)) {
                if (!isNaN(input.sebeta)) {
                    if      (input.beta - 2*input.sebeta > 0) { return parameters['+'] || null; }
                    else if (input.beta + 2*input.sebeta < 0) { return parameters['-'] || null; }
                } else {
                    if      (input.beta > 0) { return parameters['+'] || null; }
                    else if (input.beta < 0) { return parameters['-'] || null; }
                }
            } else if (!isNaN(input.or)) {
                if      (input.or > 0) { return parameters['+'] || null; }
                else if (input.or < 0) { return parameters['-'] || null; }
            }
            return null;
        });
        }

        await fetchData();
        generatePlot(data.value)
    } finally {
        isLoading.value = false;
    }
    
});

// ---------- Category Tooltip ----------
const TOOLTIP_ARROW_OFFSET = 15;

async function onTickHover(event) {
    const textEl = event.target.closest('g.tick text');
    const axisEl = textEl?.closest('g[id$="x_axis"]');
    if (!axisEl) { return; }

    const tickEls = Array.from(axisEl.querySelectorAll('g.tick'));
    const tick = xAxisTicks.value[tickEls.indexOf(textEl.parentNode)];
    if (!tick || tick.text !== textEl.textContent) { return; }

    const containerEl = event.currentTarget;
    const containerRect = containerEl.getBoundingClientRect();
    const textRect = textEl.getBoundingClientRect();
    const anchorX = textRect.left - containerRect.left;
    categoryTooltip.value = {
        visible: true,
        html: parseFields(categoryTooltipLayout.html, tick),
        left: anchorX - TOOLTIP_ARROW_OFFSET,
        top: textRect.top - containerRect.top,
        arrowLeft: TOOLTIP_ARROW_OFFSET - 7,
    };

    // ----- Keep tooltip inside the plot horizontally -----
    await nextTick();
    if (!categoryTooltipEl.value) { return; }
    const maxLeft = containerEl.clientWidth - categoryTooltipEl.value.offsetWidth;
    const left = Math.max(0, Math.min(anchorX - TOOLTIP_ARROW_OFFSET, maxLeft));
    categoryTooltip.value.left = left;
    categoryTooltip.value.arrowLeft = anchorX - left - 7;
}

function onTickLeave(event) {
    if (event.target.closest('g.tick text')) {
        categoryTooltip.value.visible = false;
    }
}

function sanitizeId(str) {
  return "phewas-" + String(str)
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-_]/gi, '-') // replace anything not a-z, 0-9, - or _ with a dash
    .replace(/-+/g, '-')           // collapse multiple dashes
}

</script>

<template>
    <IsLoading v-if="isLoading" :loadingText="'Loading ' + stratification.split('.').join(', ') + ' stratification...'" class="my-5" />
    <IsFailing v-if="isFailedPlotting" :isLoading="isLoading" :isFailed="isFailedPlotting" class="mt-10 mb-5"/>
    
    <!-- X ticks hovering panel-->
    <div class="phewas-plot-container" @mouseover="onTickHover" @mouseout="onTickLeave">
        <div :id="sanitizeId(props.stratification)"></div>
        <div
            v-if="categoryTooltip.visible"
            ref="categoryTooltipEl"
            class="lz-data_layer-tooltip category-tooltip"
            :style="{ left: categoryTooltip.left + 'px', top: categoryTooltip.top + 'px' }"
        >
            <div v-html="categoryTooltip.html"></div>
            <div class="lz-data_layer-tooltip-arrow_down category-tooltip-arrow" :style="{ left: categoryTooltip.arrowLeft + 'px' }"></div>
        </div>
    </div>

</template>

<style scoped>
/* ---------- Category Tooltip ---------- */
.phewas-plot-container {
    position: relative;
}

.category-tooltip {
    transform: translateY(calc(-100% - 8px));
    white-space: nowrap;
    pointer-events: none;
    z-index: 10;
}

.category-tooltip-arrow {
    position: absolute;
    top: 100%;
}
</style>
