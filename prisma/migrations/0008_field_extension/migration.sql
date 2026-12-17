-- הרחבת שטח: מבנים שכוחות בשטח הוסיפו לגזרת הזירה (מחוץ לרדיוס / לרחובות)
ALTER TABLE "Scene" ADD COLUMN "extraBuildingIds" TEXT[] DEFAULT ARRAY[]::TEXT[];
