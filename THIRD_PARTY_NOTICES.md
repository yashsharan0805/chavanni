# Third-party notices

Chavanni is MIT licensed (see [LICENSE](LICENSE)). Its web interface includes work by others.

## Design systems

**Glaze, Quartz, Sodium and Lime**, by Arlan Marat, from [design.how](https://design.how). MIT, © 2026 Arlan Marat. The components, tokens and styles are in `frontend/src/systems`, with the licence in `frontend/src/systems/LICENSE`. `frontend/scripts/vendor-systems.py` copies them and makes the changes: some class names carry a prefix so they don't clash with ours, and free fonts stand in for the paid ones.

**Graphite** follows the redesign that ayush-that proposed in [shantanugoel/chavanni#205](https://github.com/shantanugoel/chavanni/pull/205). Its styles are adapted from Ingot UI. MIT, © 2026 Ingot UI.

Both are used under the MIT licence:

> Permission is hereby granted, free of charge, to any person obtaining a copy of this software and associated documentation files (the "Software"), to deal in the Software without restriction, including without limitation the rights to use, copy, modify, merge, publish, distribute, sublicense, and/or sell copies of the Software, and to permit persons to whom the Software is furnished to do so, subject to the following conditions:
>
> The above copyright notice and this permission notice shall be included in all copies or substantial portions of the Software.
>
> THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE SOFTWARE.

## Icons

| Set | Used in | Licence |
| --- | --- | --- |
| [Lucide](https://lucide.dev) | Passbook, Graphite, High contrast, Sodium | ISC |
| [Phosphor](https://phosphoricons.com) | Glaze | MIT |
| [Font Awesome Free](https://fontawesome.com) solid | Quartz | Icons CC BY 4.0, code MIT |
| [Carbon](https://carbondesignsystem.com) | Lime | Apache 2.0 |

## Fonts

All are self-hosted through [Fontsource](https://fontsource.org) under the SIL Open Font License 1.1: Inter, Source Serif 4, IBM Plex Mono, Geist, Geist Mono, Mona Sans, Paper Mono, Hanken Grotesk and Commit Mono.

Glaze and Quartz were drawn with PP Neue Montreal and PP Neue Corp, which are paid fonts. They aren't included. The styles name them first, so a computer that has them installed uses them.
