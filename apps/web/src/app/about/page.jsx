import AboutExperience from "@/components/about/AboutExperience";
import JsonLd from "@/components/JsonLd";
import { founders } from "@/data/founders";
import { buildMetadata, breadcrumbSchema, organizationSchema } from "@/lib/seo";
import { absoluteUrl } from "@/lib/site";

const leadFounder = founders.find((founder) => founder.id === "manideep");
const leadPortraitSize = { width: 1254, height: 1254 };

const pageMetadata = buildMetadata({
  title: "About",
  description:
    "Discover Olentra Technologies, our founders, shared vision, and the engineering principles behind our enterprise software, AI, and cloud platforms.",
  path: "/about",
  image: {
    url: leadFounder.image,
    ...leadPortraitSize,
    alt: leadFounder.imageAlt,
  },
});

export const metadata = {
  ...pageMetadata,
  title: { absolute: pageMetadata.title },
};

export default function AboutPage() {
  return (
    <>
      <JsonLd data={organizationSchema()} />
      <JsonLd
        data={breadcrumbSchema([
          { name: "Home", path: "/" },
          { name: "About", path: "/about" },
        ])}
      />
      <JsonLd
        data={{
          "@context": "https://schema.org",
          "@type": "AboutPage",
          name: "About Olentra Technologies",
          url: absoluteUrl("/about"),
          image: absoluteUrl(leadFounder.image),
          primaryImageOfPage: {
            "@type": "ImageObject",
            url: absoluteUrl(leadFounder.image),
            ...leadPortraitSize,
          },
          mainEntity: founders.map((founder) => ({
            "@type": "Person",
            name: founder.name,
            jobTitle: founder.title,
            image: absoluteUrl(founder.image),
            url: absoluteUrl(`/about#${founder.id}`),
          })),
        }}
      />
      <AboutExperience />
    </>
  );
}
