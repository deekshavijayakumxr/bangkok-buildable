# Bangkok Buildable
### Urban Feasibility Studio

**Explore what could be built on a plot of land in Bangkok.**

Bangkok Buildable is an interactive urban feasibility tool that helps users explore preliminary building possibilities for a selected plot. It combines map-based site selection, zoning and development parameters, geospatial calculations, and conceptual building layouts to make early-stage feasibility exploration easier to understand.

The goal is to turn a plot of land and a set of planning assumptions into a visual starting point for evaluating potential development options.

**Live application:** https://bangkok-buildable.vercel.app/  
**Source code:** https://github.com/deekshavijayakumxr/bangkok-buildable

---

## What it does

- **Site selection:** Explore a site on an interactive map and define the plot boundary.
- **Site analysis:** Work with plot area, road frontage, road width, and other site inputs.
- **Development constraints:** Apply zoning-related parameters such as FAR, OSR, setbacks, height limits, and building separation.
- **Buildable envelope:** Calculate a preliminary buildable area based on the selected inputs and applicable modelled rules.
- **Concept generation:** Generate and compare conceptual development options, including courtyard and podium-and-tower arrangements.
- **Visual exploration:** Review the site and generated concepts through the application's map and visual workspace.
- **Planning comparison:** Explore differences between selected planning-rule sets, including the 2013 planning reference and draft zoning data where available.

## How it works

The application separates the interface from its geospatial and feasibility logic.

1. The user selects a location and defines a plot.
2. Site geometry is processed to derive relevant plot measurements.
3. The user supplies or selects development parameters.
4. The feasibility engine evaluates the modelled constraints and derives a preliminary buildable envelope.
5. The concept engine generates candidate building arrangements within the calculated constraints.
6. The user can compare the resulting concepts and their development metrics.

The output is intended for early-stage exploration, not final architectural design or regulatory approval.

## Technology

| Area | Technologies |
|---|---|
| Frontend | React, TypeScript |
| Build tooling | Vite |
| Interactive mapping | MapLibre GL |
| Geospatial operations | Turf.js |
| Visualisation dependencies | Three.js |
| Styling | CSS |
| Deployment | Vercel |

## Data and references

The application uses a combination of geographic data and planning references to support site exploration.

- **Bangkok Metropolitan Administration (BMA):** ArcGIS-based zoning and planning references.
- **OpenStreetMap:** Geographic features and surrounding-building information where available.
- **OpenFreeMap:** Map basemap.
- **Esri:** Satellite imagery.

Data coverage and accuracy vary by source. Some building information may be incomplete or estimated.

## Important limitations

Bangkok Buildable is a prototype for preliminary feasibility exploration.

- Not every planning parameter has been independently verified against current official regulations.
- Draft zoning information is a reference and should not be treated as enacted law.
- Some constraints may rely on user-provided inputs or assumptions.
- Surrounding-building data may be incomplete or use estimated heights.
- The application does not replace professional architectural, engineering, planning, or legal review.

Always verify applicable regulations and site conditions with authoritative sources before making development decisions.

## Run locally

### Prerequisites

- Node.js
- npm

### Installation

Clone the repository:

```bash
git clone https://github.com/deekshavijayakumxr/bangkok-buildable.git
cd bangkok-buildable
```

Install dependencies:

```bash
npm install
```

Start the development server:

```bash
npm run dev
```

Create a production build:

```bash
npm run build
```

Preview the production build locally:

```bash
npm run preview
```

## Project status

Bangkok Buildable is an evolving prototype. Its current focus is interactive site analysis, preliminary development-constraint modelling, and conceptual building generation. Further work includes validating planning rules, improving geographic data coverage, testing geometry edge cases, and refining the generated concepts.

---

**Built as an exploration of geospatial development tools, urban planning constraints, and interactive feasibility modelling.**